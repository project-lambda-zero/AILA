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

export default function SystemsImportDialog(props: SystemsImportDialogProps): JSX.Element {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SystemCSVImportResponse | null>(null);

  const clearOutcome = (): void => {
    setError(null);
    setResult(null);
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

  const doImport = async (): Promise<void> => {
    clearOutcome();
    setBusy(true);
    let body: SystemCreateRequest[];
    try {
      body = parseSystemsCsv(source);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The CSV could not be parsed.");
      setBusy(false);
      return;
    }

    try {
      const response = await importSystemsCsv({ systems: body });
      setResult(response);
      // Do not leave plaintext credentials in component state after the server
      // has consumed them. Failed rows remain actionable in the result table.
      setSource("");
      setFileName(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      if (response.created.length > 0) {
        void queryClient.invalidateQueries({ queryKey: ["systems", "list"] });
        void queryClient.invalidateQueries({ queryKey: ["topology"] });
      }
    } catch (caught) {
      // Keep the source available for correction after transport/API failure.
      setError(apiErrDetail(caught));
    } finally {
      setBusy(false);
    }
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
          <button type="button" className="vuln-btn vuln-btn--primary" onClick={() => void doImport()} disabled={busy}>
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
              <div className="ui-value-table">
                <div className="ui-value-table__region" role="region" aria-label="Rejected system rows" tabIndex={0}>
                  <table>
                    <caption>Rejected rows. Import row numbers exclude the header and start at 1.</caption>
                    <thead><tr><th scope="col">Import row</th><th scope="col">Name</th><th scope="col">Reason</th></tr></thead>
                    <tbody>
                      {result.errors.map((row) => (
                        <tr key={row.row_index}><td>{row.row_index + 1}</td><th scope="row">{row.name || "Unnamed"}</th><td>{row.reason}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </Dialog>
  );
}
