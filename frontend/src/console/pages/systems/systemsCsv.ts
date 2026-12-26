import type { SystemCreateRequest } from "../../../api/systems";

export const MAX_SYSTEMS_CSV_ROWS = 500;
export const MAX_SYSTEMS_CSV_SIZE = 8 * 1024 * 1024;

const HEADERS = [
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

type Header = (typeof HEADERS)[number];

function isNewline(value: string | undefined): boolean {
  return value === "\n" || value === "\r";
}

/** Parse RFC 4180-style rows without evaluating any cell contents. */
function parseRows(source: string): string[][] {
  if (source.length === 0) return [];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let afterQuote = false;
  let quoteLine = 1;
  let line = 1;

  const finishField = (): void => {
    row.push(field);
    field = "";
    afterQuote = false;
  };
  const finishRow = (): void => {
    finishField();
    rows.push(row);
    row = [];
  };

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (inQuotes) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
          afterQuote = true;
        }
      } else if (isNewline(char)) {
        if (char === "\r" && source[index + 1] === "\n") {
          field += "\r\n";
          index += 1;
        } else {
          field += char;
        }
        line += 1;
      } else {
        field += char;
      }
      continue;
    }

    if (afterQuote) {
      if (char === ",") {
        finishField();
      } else if (isNewline(char)) {
        if (char === "\r" && source[index + 1] === "\n") index += 1;
        line += 1;
        finishRow();
      } else {
        throw new Error(`Unexpected character after a closing quote on line ${line}.`);
      }
      continue;
    }

    if (char === '"') {
      if (field.length > 0) {
        throw new Error(`Unexpected quote in an unquoted field on line ${line}.`);
      }
      inQuotes = true;
      quoteLine = line;
    } else if (char === ",") {
      finishField();
    } else if (isNewline(char)) {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      line += 1;
      finishRow();
    } else {
      field += char;
    }
  }

  if (inQuotes) throw new Error(`Unclosed quoted field starting on line ${quoteLine}.`);
  if (field.length > 0 || row.length > 0 || afterQuote) finishRow();
  return rows;
}

function parsePort(value: string, rowNumber: number): number | undefined {
  if (value.trim() === "") return undefined;
  if (!/^[0-9]+$/.test(value.trim())) {
    throw new Error(`CSV row ${rowNumber}: port must be a whole number from 1 to 65535.`);
  }
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(`CSV row ${rowNumber}: port must be a whole number from 1 to 65535.`);
  }
  return port;
}

/** Convert CSV text to the exact SystemCreateRequest list accepted by the API.
 * Errors identify rows and fields but never include cell values, which may be
 * private keys, passwords, or passphrases. */
export function parseSystemsCsv(source: string): SystemCreateRequest[] {
  if (source.length > MAX_SYSTEMS_CSV_SIZE) {
    throw new Error("CSV input is too large. Use at most 8 MiB and 500 system rows.");
  }
  const rows = parseRows(source);
  if (rows.length === 0) throw new Error("Paste CSV data or choose a CSV file before importing.");

  const headers = rows[0].map((header, index) => {
    const withoutBom = index === 0 ? header.replace(/^\uFEFF/, "") : header;
    return withoutBom.trim().toLowerCase();
  });
  if (headers.some((header) => header === "")) {
    throw new Error("The CSV header contains an empty column name.");
  }
  const unknown = headers.find((header) => !(HEADERS as readonly string[]).includes(header));
  if (unknown !== undefined) throw new Error(`Unknown CSV column: ${unknown}.`);
  if (new Set(headers).size !== headers.length) throw new Error("The CSV header contains a duplicate column.");
  if (!headers.includes("name") || !headers.includes("host")) {
    throw new Error("The CSV header must include name and host columns.");
  }

  const systems: SystemCreateRequest[] = [];
  for (let index = 1; index < rows.length; index += 1) {
    const cells = rows[index];
    if (cells.every((cell) => cell.trim() === "")) continue;
    if (systems.length >= MAX_SYSTEMS_CSV_ROWS) {
      throw new Error(`CSV import is limited to ${MAX_SYSTEMS_CSV_ROWS} system rows per request.`);
    }
    if (cells.length > headers.length) {
      throw new Error(`CSV row ${index + 1} has more values than the header.`);
    }

    const values = new Map<Header, string>();
    headers.forEach((header, column) => values.set(header as Header, cells[column] ?? ""));
    const value = (header: Header): string => values.get(header) ?? "";
    const name = value("name").trim();
    const host = value("host").trim();
    if (!name) throw new Error(`CSV row ${index + 1}: name is required.`);
    if (name.length > 128) throw new Error(`CSV row ${index + 1}: name must use 128 characters or fewer.`);
    if (!host) throw new Error(`CSV row ${index + 1}: host is required.`);
    const role = value("role").trim();
    if (role.length > 64) throw new Error(`CSV row ${index + 1}: role must use 64 characters or fewer.`);

    const system: SystemCreateRequest = { name, host };
    const username = value("username").trim();
    const distro = value("distro").trim();
    const description = value("description");
    const port = parsePort(value("port"), index + 1);
    const privateKey = value("private_key");
    const password = value("password");
    const passphrase = value("private_key_passphrase");
    if (username) system.username = username;
    if (port !== undefined) system.port = port;
    if (distro) system.distro = distro;
    if (description) system.description = description;
    if (role) system.role = role;
    if (privateKey.trim()) system.private_key = privateKey;
    if (password) system.password = password;
    if (passphrase) system.private_key_passphrase = passphrase;
    systems.push(system);
  }

  if (systems.length === 0) throw new Error("The CSV must contain at least one system row.");
  return systems;
}
