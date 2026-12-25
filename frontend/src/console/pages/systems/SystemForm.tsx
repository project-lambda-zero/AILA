/**
 * SystemForm -- typed create / edit modal for a registered SSH system.
 *
 * Bound to the exact SystemCreateRequest / SystemUpdateRequest field spec:
 *   name         text     required (min 1, max 128)
 *   host         text     required
 *   username     text     blank by default; use a least-privilege account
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
 * Deletion is a separate destructive action inside the edit form, confirmed
 * by a nested alert dialog.
 *
 * The form body renders inside the shared WizardShell as one step so the
 * operator gets the guided chrome + invalid-field summary (AC4).
 */

import { useRef, useState, type JSX } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

import {
  useCreateSystem,
  useDeleteSystem,
  useUpdateSystem,
  type SystemBase,
  type SystemCreateRequest,
  type SystemUpdateRequest,
} from "../../../api/systems";
import { WizardShell, FieldHelp, type WizardFieldIssue } from "../../wizards";
import "./Systems.css";

const DISTRO_OPTIONS: readonly string[] = ["unknown", "ubuntu", "debian", "arch", "rhel", "alpine"];

type Mode = "create" | { edit: SystemBase };
type AuthChoice = "password" | "privateKey";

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
  username: "",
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
  if (!f.name.trim()) out.push({ label: "system name", reason: "required" });
  else if (f.name.length > 128) out.push({ label: "system name", reason: "128 characters or fewer" });
  if (!f.host.trim()) out.push({ label: "ssh host / ip", reason: "required" });
  const portNum = Number.parseInt(f.port, 10);
  if (!Number.isFinite(portNum) || portNum < 1 || portNum > 65535) {
    out.push({ label: "ssh port", reason: "must be between 1 and 65535" });
  }
  if (f.role.length > 64) out.push({ label: "role", reason: "64 characters or fewer" });
  return out;
}

export default function SystemForm(props: SystemFormProps): JSX.Element {
  const isEdit = props.mode !== "create";
  const editRow = props.mode === "create" ? null : props.mode.edit;
  const [f, setF] = useState<FieldsState>(() => (editRow ? seedFromExisting(editRow) : EMPTY));
  const [authChoice, setAuthChoice] = useState<AuthChoice>("password");
  const [interacted, setInteracted] = useState(false);

  const create = useCreateSystem();
  const update = useUpdateSystem(editRow?.id ?? null);
  const del = useDeleteSystem();

  const busy = create.isPending || update.isPending || del.isPending;
  const err = create.error ?? update.error ?? del.error;
  const errText = err instanceof Error ? err.message : null;
  const closeRef = useRef<HTMLButtonElement>(null);
  const requestClose = (): void => {
    if (!busy) props.onClose();
  };

  const set = <K extends keyof FieldsState>(k: K, v: FieldsState[K]): void => {
    setInteracted(true);
    setF((prev) => ({ ...prev, [k]: v }));
  };

  const chooseAuth = (choice: AuthChoice): void => {
    setInteracted(true);
    setAuthChoice(choice);
  };

  const issues = computeIssues(f);

  const doSubmit = (): void => {
    setInteracted(true);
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
      if (authChoice === "privateKey") {
        if (f.private_key.trim()) body.private_key = f.private_key;
        else if (f.clearKey) body.private_key = null;
        if (f.private_key_passphrase) body.private_key_passphrase = f.private_key_passphrase;
        else if (f.clearPassphrase) body.private_key_passphrase = null;
      } else {
        if (f.password) body.password = f.password;
        else if (f.clearPassword) body.password = null;
        if (f.clearKey) body.private_key = null;
      }
      update.mutate(body, { onSuccess: (row) => { props.onDone?.(row); props.onClose(); } });
    } else {
      const body: SystemCreateRequest = {
        name: f.name.trim(),
        host: f.host.trim(),
        username: f.username,
        port: portNum,
        distro: f.distro || "unknown",
        description: f.description,
        role: f.role.trim(),
      };
      if (authChoice === "privateKey") {
        if (f.private_key.trim()) body.private_key = f.private_key;
        if (f.private_key_passphrase) body.private_key_passphrase = f.private_key_passphrase;
      } else if (f.password) {
        body.password = f.password;
      }
      create.mutate(body, { onSuccess: (row) => { props.onDone?.(row); props.onClose(); } });
    }
  };

  const doDelete = (): void => {
    if (!editRow) return;
    del.mutate(editRow.id, { onSuccess: () => { props.onDone?.(null); props.onClose(); } });
  };

  const stepTitle = isEdit ? `edit system \u00b7 ${editRow?.name ?? ""}` : "register system";
  const finishLabel = isEdit
    ? (update.isPending ? "saving \u2026" : "save changes")
    : (create.isPending ? "creating \u2026" : "register system");

  return (
    <Dialog open onOpenChange={(open) => { if (!open) requestClose(); }} disablePointerDismissal={busy}>
      <DialogContent
        className="systems-dialog systems-dialog--form max-h-[90vh] overflow-auto sm:max-w-3xl"
        showCloseButton={false}
        initialFocus={closeRef}
        aria-modal="true"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{stepTitle}</DialogTitle>
          <DialogDescription>Connection details and credentials for an SSH-reachable host.</DialogDescription>
        </DialogHeader>
        <DialogClose
          ref={closeRef}
          disabled={busy}
          render={<Button variant="ghost" size="icon-sm" aria-label="close" className="systems-dialog__close" />}
        >
          <span aria-hidden="true">{"\u2715"}</span>
        </DialogClose>
        <div className="systems-wizard">
          <WizardShell
            steps={[{ id: "system", title: stepTitle, purpose: "connection details for an SSH-reachable host." }]}
            heading={isEdit ? "Edit system" : "Register system"}
            current={0}
            issues={interacted ? issues : []}
            onBack={requestClose}
            backLabel="cancel"
            onNext={() => {}}
            onFinish={doSubmit}
            finishLabel={finishLabel}
            busy={busy}
            error={errText}
          >
            {isEdit ? (
              <div className="systems-danger-zone">
                <span className="systems-danger-zone__text">remove this system from the registry</span>
                <span className="systems-flex-spacer" />
                <AlertDialog>
                  <AlertDialogTrigger render={<Button type="button" variant="destructive" size="sm" disabled={busy} />}>
                    delete
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Delete this system?</AlertDialogTitle>
                      <AlertDialogDescription>
                        {editRow?.name} will be removed from the registry. This does not delete recorded findings.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    {del.isError ? <Alert variant="destructive"><AlertDescription>{errText}</AlertDescription></Alert> : null}
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={busy}>keep</AlertDialogCancel>
                      <AlertDialogAction variant="destructive" disabled={busy} onClick={doDelete}>
                        {del.isPending ? "deleting \u2026" : "confirm delete"}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            ) : null}

            <div className="systems-form__grid">
              {textField("name", "system name", f.name, (v) => set("name", v), true)}
              {textField("host", "ssh host / ip", f.host, (v) => set("host", v), true)}
              {textFieldWithHelp(
                "username",
                "ssh username",
                f.username,
                (v) => set("username", v),
                "Use a dedicated least-privilege SSH account. Leave blank to enter one later; root is not assumed.",
              )}
              {textFieldWithHelp(
                "port",
                "ssh port",
                f.port,
                (v) => set("port", v.replace(/[^0-9]/g, "")),
                "TCP port sshd listens on. Standard is 22.",
              )}
            </div>

            <Field>
              <span className="systems-field__label-row">
                <FieldLabel htmlFor="system-distro">distribution</FieldLabel>
                <FieldHelp text="Selects the OS-specific package-manager commands the scanner runs. Pick 'unknown' if you are not sure." />
              </span>
              <Select value={f.distro} onValueChange={(value: string | null) => { if (value !== null) set("distro", value); }}>
                <SelectTrigger id="system-distro" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {DISTRO_OPTIONS.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <span className="systems-field__label-row">
                <FieldLabel htmlFor="system-role">role</FieldLabel>
                <FieldHelp text="Free-text host role or kind (e.g. vuln-scan, analysis, poc, fuzz, forensics, sandbox). Drives the role filter on the registry list. Leave blank if unspecified." />
              </span>
              <Input
                id="system-role"
                type="text"
                value={f.role}
                onChange={(e) => set("role", e.target.value)}
                maxLength={64}
                placeholder="unspecified"
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="system-description">description</FieldLabel>
              <Textarea
                id="system-description"
                value={f.description}
                onChange={(e) => set("description", e.target.value)}
                rows={2}
              />
            </Field>

            <div className="systems-secrets">
              <span className="systems-secrets__title">
                ssh credentials {isEdit ? "\u00b7 leave blank to keep existing" : ""}
              </span>
              <Field>
                <span className="systems-field__label-row">
                  <FieldLabel>authentication method</FieldLabel>
                  <FieldHelp text="Choose password or private-key authentication. Only the selected method's fields are submitted." />
                </span>
                <RadioGroup
                  aria-label="SSH authentication"
                  value={authChoice}
                  onValueChange={(value) => chooseAuth(value as AuthChoice)}
                  className="systems-auth-choice"
                >
                  <Field orientation="horizontal" className="systems-auth-choice__option">
                    <RadioGroupItem id="system-auth-password" value="password" aria-label="Password" />
                    <FieldLabel htmlFor="system-auth-password" className="font-normal">password</FieldLabel>
                  </Field>
                  <Field orientation="horizontal" className="systems-auth-choice__option">
                    <RadioGroupItem id="system-auth-private-key" value="privateKey" aria-label="Private key" />
                    <FieldLabel htmlFor="system-auth-private-key" className="font-normal">private key</FieldLabel>
                  </Field>
                </RadioGroup>
              </Field>

              {authChoice === "password" ? (
                <>
                  <Field>
                    <span className="systems-field__label-row">
                      <FieldLabel htmlFor="system-password">password</FieldLabel>
                      <FieldHelp text="Password for the selected SSH account. Stored encrypted at rest." />
                    </span>
                    <Input
                      id="system-password"
                      type="password"
                      value={f.password}
                      onChange={(e) => set("password", e.target.value)}
                      autoComplete="new-password"
                    />
                    {isEdit ? clearToggle(f.clearPassword, (v) => set("clearPassword", v), "clear stored password") : null}
                  </Field>
                  {isEdit ? (
                    <div className="systems-auth-reset">
                      <FieldDescription>
                        To make password authentication active on a system with a stored key, explicitly clear that key.
                      </FieldDescription>
                      {clearToggle(f.clearKey, (v) => set("clearKey", v), "clear stored key")}
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  <Field>
                    <span className="systems-field__label-row">
                      <FieldLabel htmlFor="system-private-key">private key (PEM)</FieldLabel>
                      <FieldHelp text="OpenSSH or PEM-format private key. Stored encrypted server-side via SecretRecord; the raw value never leaves the operator's browser except over this HTTPS submit." />
                    </span>
                    <Textarea
                      id="system-private-key"
                      value={f.private_key}
                      onChange={(e) => set("private_key", e.target.value)}
                      rows={4}
                      placeholder={isEdit ? "Leave blank to keep the stored key" : "-----BEGIN OPENSSH PRIVATE KEY-----\n\u2026\n-----END OPENSSH PRIVATE KEY-----"}
                      className="font-mono"
                    />
                    {isEdit ? clearToggle(f.clearKey, (v) => set("clearKey", v), "clear stored key") : null}
                  </Field>
                  <Field>
                    <span className="systems-field__label-row">
                      <FieldLabel htmlFor="system-private-key-passphrase">key passphrase</FieldLabel>
                      <FieldHelp text="Passphrase that unlocks the private key above. Leave blank if the key is unencrypted." />
                    </span>
                    <Input
                      id="system-private-key-passphrase"
                      type="password"
                      value={f.private_key_passphrase}
                      onChange={(e) => set("private_key_passphrase", e.target.value)}
                      autoComplete="new-password"
                    />
                    {isEdit ? clearToggle(f.clearPassphrase, (v) => set("clearPassphrase", v), "clear stored passphrase") : null}
                  </Field>
                </>
              )}
            </div>
          </WizardShell>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function textField(
  name: string,
  label: string,
  value: string,
  onChange: (v: string) => void,
  required: boolean = false,
): JSX.Element {
  const id = `system-${name}`;
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        type="text"
        name={name}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required={required}
      />
    </Field>
  );
}

function textFieldWithHelp(
  name: string,
  label: string,
  value: string,
  onChange: (v: string) => void,
  helpText: string,
): JSX.Element {
  const id = `system-${name}`;
  return (
    <Field>
      <span className="systems-field__label-row">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <FieldHelp text={helpText} />
      </span>
      <Input
        id={id}
        type="text"
        inputMode={name === "port" ? "numeric" : undefined}
        name={name}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={name === "username" ? "dedicated scanner account" : undefined}
      />
      {name === "port" ? <FieldDescription>TCP port sshd listens on. Standard is 22.</FieldDescription> : null}
      {name === "username" ? (
        <FieldDescription>Use a dedicated least-privilege account; do not assume root.</FieldDescription>
      ) : null}
    </Field>
  );
}

function clearToggle(on: boolean, set: (v: boolean) => void, label: string): JSX.Element {
  const id = `clear-${label.replace(/[^a-z]+/g, "-")}`;
  return (
    <Field orientation="horizontal" className="systems-clear-toggle w-auto items-center">
      <Checkbox
        id={id}
        checked={on}
        onCheckedChange={(checked) => set(checked === true)}
      />
      <FieldLabel htmlFor={id} className="font-normal">{label}</FieldLabel>
    </Field>
  );
}

