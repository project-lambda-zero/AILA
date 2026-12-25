import type { SystemCreateRequest, SystemCSVImportRequest } from "../../../api/systems";

export const SYSTEMS_CSV_MAX_BYTES = 8 * 1024 * 1024;
export const SYSTEMS_CSV_MAX_ROWS = 500;

const CSV_COLUMNS = [
  "name",
  "host",
  "username",
  "port",
  "distro",
  "description",
  "role",
  "private_key",
  "password",
  "private_key_passphrase",
] as const;

type CSVColumn = (typeof CSV_COLUMNS)[number];

export interface SystemsCSVIssue {
  /** Physical CSV line, including records contained in quoted fields. */
  line: number | null;
  reason: string;
}

export interface SystemsCSVParseResult {
  request: SystemCSVImportRequest;
  issues: SystemsCSVIssue[];
}

interface CSVRecord {
  fields: string[];
  line: number;
}

interface CSVReadResult {
  records: CSVRecord[];
  issue: SystemsCSVIssue | null;
}

/** Strict, bounded RFC4180 record reader. Quoted delimiters, escaped quotes,
 * and CRLF/CR/LF inside quoted fields are preserved. Syntax errors never
 * include field contents because CSV rows may contain SSH credentials. */
function readRecords(text: string): CSVReadResult {
  const records: CSVRecord[] = [];
  let row: string[] = [];
  let field = "";
  let line = 1;
  let recordLine = 1;
  let inQuotes = false;
  let quoteClosed = false;
  let justEndedRecord = true;

  const finishRecord = (): void => {
    row.push(field);
    records.push({ fields: row, line: recordLine });
    row = [];
    field = "";
    quoteClosed = false;
    justEndedRecord = true;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
          quoteClosed = true;
        }
      } else {
        field += ch;
        if (ch === "\n" || (ch === "\r" && text[i + 1] !== "\n")) line += 1;
      }
      continue;
    }

    if (ch === ",") {
      row.push(field);
      field = "";
      quoteClosed = false;
      justEndedRecord = false;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      finishRecord();
      line += 1;
      recordLine = line;
      continue;
    }

    if (ch === '"') {
      if (field.length !== 0 || quoteClosed) {
        return {
          records: [],
          issue: { line, reason: "Unexpected quote in an unquoted field or after a closing quote." },
        };
      }
      inQuotes = true;
      justEndedRecord = false;
      continue;
    }

    if (quoteClosed) {
      return {
        records: [],
        issue: { line, reason: "Only a comma or line break may follow a closing quote." },
      };
    }

    field += ch;
    justEndedRecord = false;
  }

  if (inQuotes) {
    return {
      records: [],
      issue: { line: recordLine, reason: "Unterminated quoted field." },
    };
  }

  if (!justEndedRecord || row.length > 0 || field.length > 0 || quoteClosed) finishRecord();
  return { records, issue: null };
}

export function validateSystemsCSVFile(file: Pick<File, "name" | "size">): string | null {
  if (!file.name.toLowerCase().endsWith(".csv")) return "Choose a file with a .csv extension.";
  if (file.size === 0) return "The selected CSV file is empty.";
  if (file.size > SYSTEMS_CSV_MAX_BYTES) return "The selected CSV file exceeds the 8 MiB limit.";
  return null;
}

/** Parse and validate the exact SystemCSVImportRequest accepted by the API.
 * Any issue blocks submission: FastAPI validates the request as one body, so
 * sending a partially valid client-side subset would corrupt server row
 * indexes and contradict the endpoint's per-row persistence semantics. */
export function parseSystemsCSV(text: string): SystemsCSVParseResult {
  const parsed = readRecords(text);
  if (parsed.issue) return { request: { systems: [] }, issues: [parsed.issue] };

  const records = parsed.records.filter((record) =>
    !(record.fields.length === 1 && record.fields[0] === ""));
  const header = records[0];
  if (!header) {
    return {
      request: { systems: [] },
      issues: [{ line: null, reason: "The CSV must contain a header and at least one system row." }],
    };
  }

  const headers = header.fields.map((value, index) => {
    const withoutBOM = index === 0 ? value.replace(/^\uFEFF/, "") : value;
    return withoutBOM.trim();
  });
  const allowed = new Set<string>(CSV_COLUMNS);
  const seen = new Set<string>();
  const headerProblems: string[] = [];

  for (const column of headers) {
    if (!column) headerProblems.push("Empty header names are not allowed.");
    else if (!allowed.has(column)) headerProblems.push(`Unknown column: ${column}.`);
    else if (seen.has(column)) headerProblems.push(`Duplicate column: ${column}.`);
    seen.add(column);
  }
  for (const required of ["name", "host"]) {
    if (!seen.has(required)) headerProblems.push(`Missing required column: ${required}.`);
  }
  if (headerProblems.length > 0) {
    return {
      request: { systems: [] },
      issues: [{ line: header.line, reason: [...new Set(headerProblems)].join(" ") }],
    };
  }

  const dataRecords = records.slice(1);
  const issues: SystemsCSVIssue[] = [];
  if (dataRecords.length === 0) {
    issues.push({ line: null, reason: "The CSV must contain at least one system row." });
  }
  if (dataRecords.length > SYSTEMS_CSV_MAX_ROWS) {
    issues.push({
      line: dataRecords[SYSTEMS_CSV_MAX_ROWS].line,
      reason: `The CSV exceeds the ${SYSTEMS_CSV_MAX_ROWS}-row limit.`,
    });
  }

  const systems: SystemCreateRequest[] = [];
  for (const record of dataRecords.slice(0, SYSTEMS_CSV_MAX_ROWS)) {
    if (record.fields.length !== headers.length) {
      issues.push({
        line: record.line,
        reason: `Expected ${headers.length} fields but found ${record.fields.length}.`,
      });
      continue;
    }

    // SAFETY: headers were narrowed to the fixed CSV_COLUMNS set and the field-count
    // check above guarantees one value for each key.
    const values = Object.fromEntries(headers.map((column, index) => [column, record.fields[index]])) as Record<CSVColumn, string>;
    const name = values.name.trim();
    const host = values.host.trim();
    const problems: string[] = [];
    if (!name) problems.push("name is required");
    else if (name.length > 128) problems.push("name must be 128 characters or fewer");
    if (!host) problems.push("host is required");

    const system: SystemCreateRequest = { name, host };
    const username = values.username?.trim() ?? "";
    const distro = values.distro?.trim() ?? "";
    const role = values.role?.trim() ?? "";
    if (username) system.username = username;
    if (distro) system.distro = distro;
    if (values.description) system.description = values.description;
    if (role) system.role = role;
    if (role.length > 64) problems.push("role must be 64 characters or fewer");

    const rawPort = values.port?.trim() ?? "";
    if (rawPort) {
      if (!/^\d+$/.test(rawPort)) {
        problems.push("port must be an integer from 1 to 65535");
      } else {
        const port = Number(rawPort);
        if (port < 1 || port > 65535) problems.push("port must be from 1 to 65535");
        else system.port = port;
      }
    }

    if (values.private_key) system.private_key = values.private_key;
    if (values.password) system.password = values.password;
    if (values.private_key_passphrase) system.private_key_passphrase = values.private_key_passphrase;

    if (problems.length > 0) issues.push({ line: record.line, reason: problems.join("; ") });
    else systems.push(system);
  }

  return { request: { systems }, issues };
}
