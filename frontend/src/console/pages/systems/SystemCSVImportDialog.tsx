import { useRef, useState, type JSX } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

import { useImportSystemsCSV } from "../../../api/systems";
import { apiErrDetail } from "../../../api/parse";
import {
  parseSystemsCSV,
  SYSTEMS_CSV_MAX_BYTES,
  SYSTEMS_CSV_MAX_ROWS,
  validateSystemsCSVFile,
  type SystemsCSVIssue,
} from "./csv";
import "./Systems.css";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

interface Props {
  onClose: () => void;
}

/** Native CSV file intake over the existing JSON batch endpoint. File text is
 * used only by the bounded parser and is never rendered back to the operator. */
export default function SystemCSVImportDialog(props: Props): JSX.Element {
  const importCSV = useImportSystemsCSV();
  const [file, setFile] = useState<File | null>(null);
  const [issues, setIssues] = useState<SystemsCSVIssue[]>([]);
  const [reading, setReading] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const busy = reading || importCSV.isPending;

  const requestClose = (): void => {
    if (!busy) props.onClose();
  };

  const chooseFile = (next: File | null): void => {
    importCSV.reset();
    setFile(next);
    if (!next) {
      setIssues([]);
      return;
    }
    const validationError = validateSystemsCSVFile(next);
    setIssues(validationError ? [{ line: null, reason: validationError }] : []);
  };

  const runImport = async (): Promise<void> => {
    if (!file || busy || importCSV.data) return;
    const validationError = validateSystemsCSVFile(file);
    if (validationError) {
      setIssues([{ line: null, reason: validationError }]);
      return;
    }

    importCSV.reset();
    setIssues([]);
    setReading(true);
    try {
      const parsed = parseSystemsCSV(await file.text());
      if (parsed.issues.length > 0) {
        setIssues(parsed.issues);
        return;
      }
      importCSV.mutate(parsed.request);
    } catch {
      setIssues([{ line: null, reason: "The selected file could not be read. Choose it again and retry." }]);
    } finally {
      setReading(false);
    }
  };

  const result = importCSV.data;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) requestClose(); }} disablePointerDismissal={busy}>
      <DialogContent
        className="systems-dialog systems-dialog--csv max-h-[90vh] overflow-auto sm:max-w-3xl"
        showCloseButton={false}
        initialFocus={closeRef}
        aria-modal="true"
      >
        <DialogHeader>
          <DialogTitle>import systems from CSV</DialogTitle>
          <DialogDescription>
            Validate a local CSV file, then batch register its rows. Existing systems are not changed.
          </DialogDescription>
        </DialogHeader>
        <DialogClose
          ref={closeRef}
          disabled={busy}
          render={<Button variant="ghost" size="icon-sm" aria-label="close" className="systems-dialog__close" />}
        >
          <span aria-hidden="true">{"\u2715"}</span>
        </DialogClose>

        <div className="systems-csv">
          <Field>
            <FieldLabel htmlFor="systems-csv-file">CSV file</FieldLabel>
            <Input
              id="systems-csv-file"
              type="file"
              accept=".csv,text/csv"
              disabled={busy}
              aria-describedby="systems-csv-guidance systems-csv-selection"
              onChange={(event) => chooseFile(event.target.files?.[0] ?? null)}
            />
            <FieldDescription id="systems-csv-guidance" className="systems-csv__guidance">
              UTF-8 RFC4180 CSV, up to {formatBytes(SYSTEMS_CSV_MAX_BYTES)} and {SYSTEMS_CSV_MAX_ROWS} data rows.
              Required columns: <code>name</code>, <code>host</code>. Optional columns: <code>username</code>, <code>port</code>, <code>distro</code>, <code>description</code>, <code>role</code>, <code>private_key</code>, <code>password</code>, <code>private_key_passphrase</code>.
              Blank optional values use server defaults. File contents and secret values are never previewed.
            </FieldDescription>
          </Field>

          <div id="systems-csv-selection" className="systems-csv__selection" role="status">
            {file ? (
              <>
                <span className="systems-csv__filename">{file.name}</span>
                <span className="systems-muted">{formatBytes(file.size)}</span>
              </>
            ) : (
              <span className="systems-muted">No file selected.</span>
            )}
          </div>

          {issues.length > 0 ? (
            <Alert variant="destructive">
              <AlertTitle>CSV needs correction</AlertTitle>
              <AlertDescription>
                <ul className="systems-csv__issues">
                  {issues.map((issue, index) => (
                    <li key={`${issue.line ?? "file"}-${index}`}>
                      {issue.line === null ? "" : `Line ${issue.line}: `}{issue.reason}
                    </li>
                  ))}
                </ul>
                <span>Nothing was submitted. Correct the file or choose another one.</span>
              </AlertDescription>
            </Alert>
          ) : null}

          {importCSV.isError ? (
            <Alert variant="destructive">
              <AlertTitle>CSV import failed</AlertTitle>
              <AlertDescription>{apiErrDetail(importCSV.error)}</AlertDescription>
            </Alert>
          ) : null}

          {result ? (
            <section className="systems-csv__results" aria-label="CSV import results" aria-live="polite">
              <h3 className="systems-detail__section-title">Import results</h3>
              <p role="status" className="systems-csv__summary">
                {result.created.length} created; {result.errors.length} failed.
              </p>
              {result.created.length > 0 ? (
                <div>
                  <h4 className="systems-csv__result-heading">Created systems</h4>
                  <ul className="systems-csv__result-list" aria-label="Created systems">
                    {result.created.map((system) => (
                      <li key={system.id}>
                        <span className="systems-csv__filename">{system.name}</span>
                        <span className="systems-record__mono">{system.host}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {result.errors.length > 0 ? (
                <div>
                  <h4 className="systems-csv__result-heading">Failed rows</h4>
                  <ul className="systems-csv__result-list systems-csv__result-list--errors" aria-label="Failed rows">
                    {result.errors.map((error) => (
                      <li key={error.row_index}>
                        <span>Data row {error.row_index + 1}: {error.name}</span>
                        <span>{error.reason}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
          ) : null}

          <div className="systems-csv__actions">
            <Button type="button" variant="outline" onClick={requestClose} disabled={busy}>
              {result ? "done" : "cancel"}
            </Button>
            <Button
              type="button"
              onClick={() => void runImport()}
              disabled={!file || busy || issues.length > 0 || Boolean(result)}
            >
              {busy ? <><Spinner /> importing {"\u2026"}</> : result ? "imported" : "import systems"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
