import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ChangeEvent, type JSX } from "react";

import { apiErrDetail } from "../../../api/parse";
import {
  importSystemsCsv,
  type SystemCreateRequest,
  type SystemCSVImportResponse,
} from "../../../api/systems";
import { Dialog } from "../../ui";
import "../vulnerability/styles.css";

import {
  MAX_SYSTEMS_CSV_ROWS,
  MAX_SYSTEMS_CSV_SIZE,
  parseSystemsCsv,
} from "./systemsCsv";

interface SystemsImportDialogProps {
  onClose: () => void;
}

interface FailedRowDraft {
  rowIndex: number;
  reason: string;
  fields: SystemCreateRequest;
  secrets: { privateKey: string; password: string; passphrase: string };
}

function nonsecretRow(row: SystemCreateRequest | undefined, fallbackName: string): SystemCreateRequest {
  const fields = { ...(row ?? { name: fallbackName, host: "" }) };
  delete fields.private_key;
  delete fields.password;
  delete fields.private_key_passphrase;
  return fields;
}

function csvCell(value: string | number | undefined): string {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function downloadFailedRows(rows: FailedRowDraft[]): void {
  const header = ["name", "host", "username", "port", "distro", "description", "role"];
  const lines = rows.map(({ fields }) => [fields.name, fields.host, fields.username, fields.port, fields.distro, fields.description, fields.role].map(csvCell).join(","));
  const blob = new Blob([[header.join(","), ...lines].join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "systems-import-failed.csv";
  anchor.click();
  URL.revokeObjectURL(url);
}

export default function SystemsImportDialog(props: SystemsImportDialogProps): JSX.Element {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SystemCSVImportResponse | null>(null);
  const [failedRows, setFailedRows] = useState<FailedRowDraft[]>([]);

  const clearOutcome = (): void => {
    setError(null);
    setResult(null);
    setFailedRows([]);
  };

  const chooseFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    if (!file) return;
    clearOutcome();
    setSource("");
    setFileName(null);
    if (file.size > MAX_SYSTEMS_CSV_SIZE) {
      setError("CSV files must be 8 MiB or smaller.");
      event.target.value = "";
      return;
    }
    setBusy(true);
    try {
      const text = await file.text();
      setSource(text);
      setFileName(file.name);
    } catch {
      setError("The selected CSV file could not be read. Choose the file again or paste its contents.");
      event.target.value = "";
    } finally {
      setBusy(false);
    }
  };

  const runImport = async (body: SystemCreateRequest[], retry: boolean): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      const response = await importSystemsCsv({ systems: body });
      setResult((current) => retry && current
        ? { created: [...current.created, ...response.created], errors: response.errors }
        : response);
      setFailedRows(response.errors.map((row) => ({
        rowIndex: row.row_index,
        reason: row.reason,
        fields: nonsecretRow(body[row.row_index], row.name),
        secrets: { privateKey: "", password: "", passphrase: "" },
      })));
      // The original source and all submitted secrets are released after every
      // server response. Rejected rows retain only structured nonsecret data;
      // any credential needed for a retry must be entered again explicitly.
      setSource("");
      setFileName(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      if (response.created.length > 0) {
        void queryClient.invalidateQueries({ queryKey: ["systems", "list"] });
        void queryClient.invalidateQueries({ queryKey: ["topology"] });
      }
    } catch (caught) {
      // Keep source or corrected failed rows available after transport failure.
      setError(apiErrDetail(caught));
    } finally {
      setBusy(false);
    }
  };

  const doImport = async (): Promise<void> => {
    clearOutcome();
    let body: SystemCreateRequest[];
    try {
      body = parseSystemsCsv(source);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The CSV could not be parsed.");
      return;
    }
    await runImport(body, false);
  };

  const retryFailed = async (): Promise<void> => {
    const body = failedRows.map(({ fields, secrets }) => ({
      ...fields,
      ...(secrets.privateKey.trim() ? { private_key: secrets.privateKey } : {}),
      ...(secrets.password ? { password: secrets.password } : {}),
      ...(secrets.passphrase ? { private_key_passphrase: secrets.passphrase } : {}),
    }));
    await runImport(body, true);
  };

  const updateFailedRow = (index: number, field: keyof SystemCreateRequest, value: string): void => {
    setFailedRows((current) => current.map((row, rowIndex) => rowIndex === index
      ? { ...row, fields: { ...row.fields, [field]: field === "port" ? (value === "" ? undefined : Number(value)) : value } }
      : row));
  };

  const updateFailedSecret = (index: number, field: keyof FailedRowDraft["secrets"], value: string): void => {
    setFailedRows((current) => current.map((row, rowIndex) => rowIndex === index
      ? { ...row, secrets: { ...row.secrets, [field]: value } }
      : row));
  };

  return (
    <Dialog
      title="Import systems from CSV"
      onClose={() => { if (!busy) props.onClose(); }}
      wide
      footer={(
        <div className="vuln-actions">
          <button type="button" className="vuln-btn" onClick={props.onClose} disabled={busy}>
            {result ? "Done" : "Cancel"}
          </button>
          <button type="button" className="vuln-btn vuln-btn--primary" onClick={() => void doImport()} disabled={busy || result !== null}>
            {busy ? "Importing…" : "Import systems"}
          </button>
        </div>
      )}
    >
      <div className="vuln-stack">
        <p className="vuln-prose">
          Import up to {MAX_SYSTEMS_CSV_ROWS} systems. The required columns are name and host; optional columns are
          username, port, distro, description, role, private_key, password, and private_key_passphrase.
          Quote fields containing commas, quotes, or newlines, and double quotes inside quoted fields.
        </p>
        <p className="vuln-help">
          Secret columns are sent only with this import request. They are not written to TanStack Query or browser
          storage, and secret values are never included in the row results.
        </p>

        <div className="vuln-field">
          <label className="vuln-field-label" htmlFor="systems-csv-file">Choose CSV file</label>
          <input
            ref={fileInputRef}
            id="systems-csv-file"
            className="vuln-input"
            type="file"
            accept=".csv,text/csv"
            onChange={(event) => void chooseFile(event)}
            disabled={busy}
            aria-describedby="systems-csv-file-help"
          />
          <span id="systems-csv-file-help" className="vuln-help">
            Maximum file size: 8 MiB. {fileName ? `Loaded ${fileName}.` : "You can also paste CSV below."}
          </span>
        </div>

        <div className="vuln-field">
          <label className="vuln-field-label" htmlFor="systems-csv-source">CSV data</label>
          <textarea
            id="systems-csv-source"
            className="vuln-textarea vuln-textarea--code"
            value={source}
            onChange={(event) => {
              setSource(event.target.value);
              setFileName(null);
              clearOutcome();
            }}
            rows={12}
            placeholder={"name,host,username,port,distro,description,role\nweb-01,192.0.2.10,root,22,ubuntu,Web server,vuln-scan"}
            spellCheck={false}
            disabled={busy}
            data-dialog-initial-focus
            aria-describedby="systems-csv-source-help"
          />
          <span id="systems-csv-source-help" className="vuln-help">
            Blank lines are ignored. The header is required; omitted optional values use the same defaults as registering one system.
          </span>
        </div>

        {error ? <p className="vuln-error" role="alert">{error}</p> : null}

        {result ? (
          <section className="vuln-stack" aria-labelledby="systems-import-results">
            <h3 id="systems-import-results" className="vuln-field-label" style={{ margin: 0 }}>Import results</h3>
            <p className="vuln-help" role="status">
              {result.created.length} created; {result.errors.length} failed. Successful creations remain registered even when other rows fail.
            </p>

            {result.created.length > 0 ? (
              <div className="ui-value-table">
                <div className="ui-value-table__region" role="region" aria-label="Created systems" tabIndex={0}>
                  <table>
                    <caption>Systems created by this import.</caption>
                    <thead><tr><th scope="col">ID</th><th scope="col">Name</th><th scope="col">Host</th></tr></thead>
                    <tbody>
                      {result.created.map((system) => (
                        <tr key={system.id}><td>{system.id}</td><th scope="row">{system.name}</th><td>{system.host}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}

            {result.errors.length > 0 ? (
              <div className="vuln-stack">
                <div className="ui-value-table">
                  <div className="ui-value-table__region" role="region" aria-label="Rejected system rows" tabIndex={0}>
                    <table>
                      <caption>Rejected rows. Correct them below, then retry only these rows. Import row numbers exclude the header.</caption>
                      <thead><tr><th scope="col">Import row</th><th scope="col">Name</th><th scope="col">Reason</th></tr></thead>
                      <tbody>
                        {failedRows.map((row) => (
                          <tr key={`${row.rowIndex}:${row.fields.name}`}><td>{row.rowIndex + 1}</td><th scope="row">{row.fields.name || "Unnamed"}</th><td>{row.reason}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {failedRows.map((row, index) => {
                  const rowNumber = row.rowIndex + 1;
                  const textField = (field: "name" | "host" | "username" | "distro" | "description" | "role", label: string): JSX.Element => (
                    <label className="vuln-field-label">
                      {label} for failed row {rowNumber}
                      <input className="vuln-input" value={row.fields[field] ?? ""} onChange={(event) => updateFailedRow(index, field, event.target.value)} disabled={busy} />
                    </label>
                  );
                  return (
                    <fieldset key={`editor-${row.rowIndex}-${index}`} className="vuln-stack" disabled={busy}>
                      <legend className="vuln-field-label">Correct failed import row {rowNumber}</legend>
                      {textField("name", "Name")}
                      {textField("host", "Host")}
                      {textField("username", "Username")}
                      <label className="vuln-field-label">
                        Port for failed row {rowNumber}
                        <input className="vuln-input" type="number" min={1} max={65535} step={1} value={row.fields.port ?? ""} onChange={(event) => updateFailedRow(index, "port", event.target.value)} />
                      </label>
                      {textField("distro", "Distribution")}
                      {textField("description", "Description")}
                      {textField("role", "Role")}
                      <p className="vuln-help">Credentials from the original import were discarded. Re-enter only credentials required for this row.</p>
                      <label className="vuln-field-label">
                        Private key for failed row {rowNumber} (optional)
                        <textarea className="vuln-textarea vuln-textarea--code" rows={3} value={row.secrets.privateKey} onChange={(event) => updateFailedSecret(index, "privateKey", event.target.value)} autoComplete="off" />
                      </label>
                      <label className="vuln-field-label">
                        Password for failed row {rowNumber} (optional)
                        <input className="vuln-input" type="password" value={row.secrets.password} onChange={(event) => updateFailedSecret(index, "password", event.target.value)} autoComplete="new-password" />
                      </label>
                      <label className="vuln-field-label">
                        Key passphrase for failed row {rowNumber} (optional)
                        <input className="vuln-input" type="password" value={row.secrets.passphrase} onChange={(event) => updateFailedSecret(index, "passphrase", event.target.value)} autoComplete="new-password" />
                      </label>
                    </fieldset>
                  );
                })}
                <div className="vuln-actions">
                  <button type="button" className="vuln-btn" onClick={() => downloadFailedRows(failedRows)} disabled={busy}>Download failed rows as CSV</button>
                  <button type="button" className="vuln-btn vuln-btn--primary" onClick={() => void retryFailed()} disabled={busy || failedRows.length === 0}>
                    {busy ? "Retrying…" : `Retry ${failedRows.length} failed ${failedRows.length === 1 ? "row" : "rows"} only`}
                  </button>
                </div>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </Dialog>
  );
}
