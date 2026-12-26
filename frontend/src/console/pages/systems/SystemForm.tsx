/**
 * SystemForm -- typed create / edit modal for a registered SSH system.
 *
 * Bound to the exact SystemCreateRequest / SystemUpdateRequest field spec:
 *   name         text     required (min 1, max 128)
 *   host         text     required
 *   username     text     default 'root'
 *   port         number   1..65535, default 22
 *   distro       select   default 'unknown'  (ubuntu|debian|arch|rhel|alpine|unknown)
 *   description  textarea default ''
 *   private_key  textarea PEM (optional; encrypted via SecretRecord)
 *   password     password (optional; encrypted)
 *   private_key_passphrase password (optional; encrypted)
 *
 * Every request body carries ONLY declared keys (server has extra="forbid").
 * On PUT, empty secret fields are omitted so the existing secret is
 * preserved; explicit "clear" buttons send null.
 *
 * Deletion is a separate danger action inside the edit form -- confirmed inline.
 *
 * The form body renders inside the shared WizardShell as one step so the
 * operator gets the guided chrome + invalid-field summary (AC4).
 */

import { useRef, useState, type JSX } from "react";

import { apiErrDetail } from "../../../api/parse";
import {
  useCreateSystem,
  useDeleteSystem,
  useUpdateSystem,
  type SystemBase,
  type SystemCreateRequest,
  type SystemUpdateRequest,
} from "../../../api/systems";
import { Dialog } from "../../ui";
import { WizardShell, type WizardFieldIssue } from "../../wizards";
import "../vulnerability/styles.css";

const DISTRO_OPTIONS: readonly string[] = ["unknown", "ubuntu", "debian", "arch", "rhel", "alpine"];

type Mode = "create" | { edit: SystemBase };

interface SystemFormProps {
  mode: Mode;
  onClose: () => void;
  /** Fired after a successful create/update/delete so the parent can refetch. */
  onDone?: (system: SystemBase | null) => void;
}

interface FieldsState {
  name: string;
  host: string;
  username: string;
  port: string;
  distro: string;
  description: string;
  role: string;
  private_key: string;
  password: string;
  private_key_passphrase: string;
  /** Set to true when the operator explicitly clears the value; on PUT we
   *  send `null` for the flagged field to instruct the backend to wipe it. */
  clearKey: boolean;
  clearPassword: boolean;
  clearPassphrase: boolean;
}

function seedFromExisting(row: SystemBase): FieldsState {
  return {
    name: row.name,
    host: row.host,
    username: row.username,
    port: String(row.port),
    distro: row.distro,
    description: row.description,
    role: row.role,
    private_key: "",
    password: "",
    private_key_passphrase: "",
    clearKey: false,
    clearPassword: false,
    clearPassphrase: false,
  };
}

const EMPTY: FieldsState = {
  name: "",
  host: "",
  username: "root",
  port: "22",
  distro: "unknown",
  description: "",
  role: "",
  private_key: "",
  password: "",
  private_key_passphrase: "",
  clearKey: false,
  clearPassword: false,
  clearPassphrase: false,
};

function computeIssues(f: FieldsState): WizardFieldIssue[] {
  const out: WizardFieldIssue[] = [];
  if (!f.name.trim()) out.push({ label: "System name", reason: "Enter a system name.", fieldId: "system-name" });
  else if (f.name.length > 128) out.push({ label: "System name", reason: "Use 128 characters or fewer.", fieldId: "system-name" });
  if (!f.host.trim()) out.push({ label: "SSH host or IP", reason: "Enter an SSH host or IP address.", fieldId: "system-host" });
  const portNum = Number.parseInt(f.port, 10);
  if (!Number.isFinite(portNum) || portNum < 1 || portNum > 65535) {
    out.push({ label: "SSH port", reason: "Enter a whole number from 1 to 65535.", fieldId: "system-port" });
  }
  if (f.role.length > 64) out.push({ label: "Role", reason: "Use 64 characters or fewer.", fieldId: "system-role" });
  return out;
}

export default function SystemForm(props: SystemFormProps): JSX.Element {
  const isEdit = props.mode !== "create";
  const editRow = props.mode === "create" ? null : props.mode.edit;
  const [f, setF] = useState<FieldsState>(() => (editRow ? seedFromExisting(editRow) : EMPTY));
  const [confirmDelete, setConfirmDelete] = useState<boolean>(false);
  const deleteTriggerRef = useRef<HTMLButtonElement>(null);

  const create = useCreateSystem();
  const update = useUpdateSystem(editRow?.id ?? null);
  const del = useDeleteSystem();

  const busy = create.isPending || update.isPending || del.isPending;
  const mutationError = create.error ?? update.error;
  const errText = mutationError ? apiErrDetail(mutationError) : null;

  const set = <K extends keyof FieldsState>(k: K, v: FieldsState[K]): void => {
    setF((prev) => ({ ...prev, [k]: v }));
  };

  const issues = computeIssues(f);
  const issueFor = (fieldId: string): string | undefined =>
    issues.find((issue) => issue.fieldId === fieldId)?.reason;

  const doSubmit = (): void => {
    if (issues.length > 0) return;
    const portNum = Number.parseInt(f.port, 10);
    if (isEdit && editRow) {
      const body: SystemUpdateRequest = {};
      if (f.name !== editRow.name) body.name = f.name.trim();
      if (f.host !== editRow.host) body.host = f.host.trim();
      if (f.username !== editRow.username) body.username = f.username;
      if (portNum !== editRow.port) body.port = portNum;
      if (f.distro !== editRow.distro) body.distro = f.distro;
      if (f.description !== editRow.description) body.description = f.description;
      if (f.role !== editRow.role) body.role = f.role.trim();
      if (f.private_key.trim()) body.private_key = f.private_key;
      else if (f.clearKey) body.private_key = null;
      if (f.password) body.password = f.password;
      else if (f.clearPassword) body.password = null;
      if (f.private_key_passphrase) body.private_key_passphrase = f.private_key_passphrase;
      else if (f.clearPassphrase) body.private_key_passphrase = null;
      update.mutate(body, { onSuccess: (row) => { props.onDone?.(row); props.onClose(); } });
    } else {
      const body: SystemCreateRequest = {
        name: f.name.trim(),
        host: f.host.trim(),
        username: f.username || "root",
        port: portNum,
        distro: f.distro || "unknown",
        description: f.description,
        role: f.role.trim(),
      };
      if (f.private_key.trim()) body.private_key = f.private_key;
      if (f.password) body.password = f.password;
      if (f.private_key_passphrase) body.private_key_passphrase = f.private_key_passphrase;
      create.mutate(body, { onSuccess: (row) => { props.onDone?.(row); props.onClose(); } });
    }
  };

  const doDelete = (): void => {
    if (!editRow) return;
    del.mutate(editRow.id, { onSuccess: () => { props.onDone?.(null); props.onClose(); } });
  };

  const cancelDelete = (): void => {
    setConfirmDelete(false);
    requestAnimationFrame(() => deleteTriggerRef.current?.focus());
  };

  const stepTitle = isEdit ? `Edit system: ${editRow?.name ?? ""}` : "Register system";
  const finishLabel = isEdit
    ? (update.isPending ? "Saving…" : "Save changes")
    : (create.isPending ? "Creating…" : "Register system");

  return (
    <Dialog title={stepTitle} onClose={props.onClose} wide>
      <WizardShell
        steps={[{
          id: "system",
          title: "Connection details",
          purpose: "Configure the SSH connection and credentials for this host. Values remain intact if saving fails.",
        }]}
        current={0}
        issues={issues}
        onBack={props.onClose}
        backLabel="Cancel"
        onNext={doSubmit}
        onFinish={doSubmit}
        finishLabel={finishLabel}
        busy={busy}
        error={errText}
        onRetry={errText ? doSubmit : undefined}
        retryLabel={isEdit ? "Retry save" : "Retry registration"}
      >
        <div className="vuln-form-grid">
          <TextField
            id="system-name"
            label="System name"
            value={f.name}
            onChange={(value) => set("name", value)}
            required
            initialFocus
            error={issueFor("system-name")}
          />
          <TextField
            id="system-host"
            label="SSH host or IP"
            value={f.host}
            onChange={(value) => set("host", value)}
            required
            error={issueFor("system-host")}
          />
          <TextField
            id="system-username"
            label="SSH username"
            value={f.username}
            onChange={(value) => set("username", value)}
            helpText="Account the scanner uses to log in over SSH. Defaults to root."
          />
          <TextField
            id="system-port"
            label="SSH port"
            value={f.port}
            onChange={(value) => set("port", value.replace(/[^0-9]/g, ""))}
            helpText="TCP port where sshd listens. The standard port is 22."
            inputMode="numeric"
            error={issueFor("system-port")}
          />
        </div>

        <div className="vuln-form-grid">
          <div className="vuln-field">
            <label className="vuln-field-label" htmlFor="system-distro">Distribution</label>
            <select
              id="system-distro"
              className="vuln-select"
              value={f.distro}
              onChange={(event) => set("distro", event.target.value)}
              aria-describedby="system-distro-help"
            >
              {DISTRO_OPTIONS.map((distro) => <option key={distro} value={distro}>{distro}</option>)}
            </select>
            <span id="system-distro-help" className="vuln-help">
              Selects the OS-specific package-manager commands the scanner runs. Choose unknown if you are not sure.
            </span>
          </div>
          <TextField
            id="system-role"
            label="Role"
            value={f.role}
            onChange={(value) => set("role", value)}
            helpText="Free-text host role, such as vuln-scan, analysis, poc, fuzz, forensics, or sandbox. This drives the registry role filter. Leave blank if unspecified."
            placeholder="Unspecified"
            maxLength={64}
            error={issueFor("system-role")}
          />
        </div>

        <div className="vuln-field">
          <label className="vuln-field-label" htmlFor="system-description">Description</label>
          <textarea
            id="system-description"
            className="vuln-textarea"
            value={f.description}
            onChange={(event) => set("description", event.target.value)}
            rows={3}
          />
        </div>

        <section className="vuln-stack" aria-labelledby="system-secrets-heading">
          <h3 id="system-secrets-heading" className="vuln-field-label" style={{ margin: 0 }}>
            SSH secrets{isEdit ? ": leave blank to keep existing values" : ""}
          </h3>
          <div className="vuln-field">
            <label className="vuln-field-label" htmlFor="system-private-key">Private key (PEM)</label>
            <textarea
              id="system-private-key"
              className="vuln-textarea vuln-textarea--code"
              value={f.private_key}
              onChange={(event) => set("private_key", event.target.value)}
              rows={4}
              placeholder={isEdit ? "Leave blank to keep the stored key" : "-----BEGIN OPENSSH PRIVATE KEY-----\n…\n-----END OPENSSH PRIVATE KEY-----"}
              aria-describedby="system-private-key-help"
              spellCheck={false}
            />
            <span id="system-private-key-help" className="vuln-help">
              OpenSSH or PEM private key, encrypted at rest. {isEdit ? "Enter a replacement or use the clear option below to remove the stored key." : "Leave blank when using password authentication."}
            </span>
            {isEdit ? <ClearToggle on={f.clearKey} set={(value) => set("clearKey", value)} label="Clear stored private key if no replacement is entered" /> : null}
          </div>
          <div className="vuln-form-grid">
            <div className="vuln-field">
              <label className="vuln-field-label" htmlFor="system-password">Password</label>
              <input
                id="system-password"
                className="vuln-input"
                type="password"
                value={f.password}
                onChange={(event) => set("password", event.target.value)}
                autoComplete="new-password"
                aria-describedby="system-password-help"
              />
              <span id="system-password-help" className="vuln-help">
                Optional password authentication, encrypted at rest. Used when no private key is stored.
              </span>
              {isEdit ? <ClearToggle on={f.clearPassword} set={(value) => set("clearPassword", value)} label="Clear stored password if no replacement is entered" /> : null}
            </div>
            <div className="vuln-field">
              <label className="vuln-field-label" htmlFor="system-passphrase">Key passphrase</label>
              <input
                id="system-passphrase"
                className="vuln-input"
                type="password"
                value={f.private_key_passphrase}
                onChange={(event) => set("private_key_passphrase", event.target.value)}
                autoComplete="new-password"
                aria-describedby="system-passphrase-help"
              />
              <span id="system-passphrase-help" className="vuln-help">
                Passphrase that decrypts the private key. Leave blank if the key is unencrypted.
              </span>
              {isEdit ? <ClearToggle on={f.clearPassphrase} set={(value) => set("clearPassphrase", value)} label="Clear stored passphrase if no replacement is entered" /> : null}
            </div>
          </div>
        </section>

        {isEdit && editRow ? (
          <section className="vuln-stack" aria-labelledby="system-delete-heading">
            <h3 id="system-delete-heading" className="vuln-field-label" style={{ margin: 0 }}>Delete system</h3>
            <p className="vuln-prose">
              Deleting {editRow.name} permanently removes its registry entry and stored SSH credentials. You will no longer be able to manage this host through this system registration.
            </p>
            {confirmDelete ? (
              <>
                <p className="vuln-error" role="alert">Confirm that you want to delete {editRow.name}. This action cannot be undone.</p>
                <div className="vuln-actions">
                  <button type="button" className="vuln-btn vuln-btn--danger" onClick={doDelete} disabled={busy}>
                    {del.isPending ? "Deleting…" : `Delete ${editRow.name}`}
                  </button>
                  <button type="button" className="vuln-btn" onClick={cancelDelete} disabled={busy} autoFocus>
                    Keep system
                  </button>
                </div>
              </>
            ) : (
              <div className="vuln-actions">
                <button ref={deleteTriggerRef} type="button" className="vuln-btn vuln-btn--danger" onClick={() => setConfirmDelete(true)} disabled={busy}>
                  Delete system
                </button>
              </div>
            )}
            {del.isError ? (
              <p className="vuln-error" role="alert">
                Delete failed: {apiErrDetail(del.error)} Your entries are preserved and the system remains registered. Retry when ready.
              </p>
            ) : null}
          </section>
        ) : null}
      </WizardShell>
    </Dialog>
  );
}

interface TextFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  helpText?: string;
  error?: string;
  initialFocus?: boolean;
  placeholder?: string;
  maxLength?: number;
  inputMode?: "numeric";
}

function TextField(props: TextFieldProps): JSX.Element {
  const helpId = `${props.id}-help`;
  const errorId = `${props.id}-error`;
  const describedBy = [props.helpText ? helpId : null, props.error ? errorId : null]
    .filter(Boolean)
    .join(" ") || undefined;
  return (
    <div className="vuln-field">
      <label className="vuln-field-label" htmlFor={props.id}>
        {props.label}{props.required ? " (required)" : ""}
      </label>
      <input
        id={props.id}
        name={props.id}
        className="vuln-input"
        type="text"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        required={props.required}
        placeholder={props.placeholder}
        maxLength={props.maxLength}
        inputMode={props.inputMode}
        aria-invalid={props.error ? true : undefined}
        aria-describedby={describedBy}
        data-dialog-initial-focus={props.initialFocus ? true : undefined}
      />
      {props.helpText ? <span id={helpId} className="vuln-help">{props.helpText}</span> : null}
      {props.error ? <span id={errorId} className="vuln-error">{props.error}</span> : null}
    </div>
  );
}

function ClearToggle({ on, set, label }: { on: boolean; set: (value: boolean) => void; label: string }): JSX.Element {
  return (
    <label className="vuln-field-label">
      <input type="checkbox" checked={on} onChange={(event) => set(event.target.checked)} /> {label}
    </label>
  );
}
