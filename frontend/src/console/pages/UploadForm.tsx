/**
 * UploadForm -- honest multipart target-upload window for the VR and malware
 * modules. Opens as a bespoke registry page (`vr:new-target` /
 * `malware:new-target`) and drives creation via the three upload endpoints:
 *
 *   VR android_apk           POST /vr/targets/upload-apk        (single-shot)
 *   VR file-binary kinds     POST /vr/targets  ->  POST /vr/targets/{id}/upload
 *   VR descriptor kinds      POST /vr/targets                    (JSON only)
 *   Malware file sample kinds POST /malware/targets/upload        (single-shot)
 *   Malware source/path descriptors POST /malware/targets         (JSON only)
 *
 * Malware targets pick a sample source: a file upload, or a path descriptor
 * naming a sample the ingestion service can already read.
 *
 * The kind picker drives which body a submit builds. File kinds render a real
 * `<input type=file>` and disable submit until a file is picked; descriptor
 * kinds render typed scalar inputs and post a JSON descriptor. There is no
 * raw-JSON editor and no fabricated payload -- every field maps 1:1 to a
 * declared Pydantic field on the corresponding Create model.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { JSX, ReactNode } from "react";

import type { ApiError } from "../../api/client";
import { apiErrDetail } from "../../api/parse";
import {
  useCreateMalwareTarget,
  useCreateVrTarget,
  useUploadApkTarget,
  useUploadMalwareTarget,
  useUploadVrBinary,
  useWorkspaces,
} from "../../api/intake";
import type {
  MalwareDescriptorKey,
  MalwareTargetCreatePayload,
  MalwareTargetKind,
  MalwareUploadTargetKind,
  VRTargetKind,
} from "../../api/intake";
import {
  buildVRSourceDescriptor,
  repositorySemantics,
  useIcuHubSourceConnections,
  validateIcuHubRef,
  validateIcuHubRepository,
} from "../../api/sourceIntake";
import type { VRSourceType } from "../../api/sourceIntake";
import type { WindowChromeProps } from "../contract";
import { ConsoleWindow } from "../window";
import { WizardShell, FieldHelp } from "../wizards";
import type { WizardFieldIssue, WizardStepDef } from "../wizards";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";

/* -------------------------------------------------------------------------- *
 * Per-kind spec
 * -------------------------------------------------------------------------- */

interface DescField {
  name: string;
  label: string;
  placeholder: string;
  required?: boolean;
}

/** Which shape of submit this kind uses. Drives the render + the mutation. */
type KindMode =
  | "vr-apk"         // POST /vr/targets/upload-apk
  | "vr-upload"      // POST /vr/targets  ->  POST /vr/targets/{id}/upload
  | "vr-descriptor"  // POST /vr/targets  (JSON only)
  | "mal-upload"     // POST /malware/targets/upload
  | "mal-source"     // POST /malware/targets  (source repository descriptor)
  | "mal-descriptor"; // POST /malware/targets  (JSON descriptor, no file)

interface KindSpec {
  key: string;
  label: string;
  group: string;
  mode: KindMode;
  /** File input hint (accept, hint text). Omitted for descriptor kinds. */
  file?: { accept: string; hint: string };
  /** Extra scalar descriptor fields carried alongside the file / on the JSON body. */
  descriptor: DescField[];
  /** Malware only: descriptor fields for the no-file create path, naming a
   * sample the ingestion service can already read. */
  pathDescriptor?: Array<DescField & { name: MalwareDescriptorKey }>;
}

/** How a malware target is supplied: a file upload, or a JSON descriptor
 * pointing at a sample already on the ingestion host. */
type MalwareSource = "upload" | "descriptor";

const MAL_SOURCE_LABEL = {
  upload: "upload file",
  descriptor: "path descriptor",
} satisfies Record<MalwareSource, string>;

const IDA_PATH: DescField & { name: MalwareDescriptorKey } = {
  name: "binary_path",
  label: "binary path",
  placeholder: "absolute path the IDA MCP host can read",
  required: true,
};
const AUDIT_PATH: DescField & { name: MalwareDescriptorKey } = {
  name: "sample_path",
  label: "sample path",
  placeholder: "absolute path the audit-mcp host can read",
  required: true,
};

/** VR kinds, laid out in the same groups as IntakeWizard's kind grid so the
 * operator experience is consistent. */
const VR_KINDS: KindSpec[] = [
  {
    key: "source_repo",
    label: "source repo",
    group: "source",
    mode: "vr-descriptor",
    descriptor: [
      { name: "repo_url", label: "repo url", placeholder: "https://github.com/org/proj", required: true },
      { name: "ref", label: "ref / branch", placeholder: "main" },
    ],
  },
  {
    key: "patch_diff",
    label: "patch diff",
    group: "source",
    mode: "vr-descriptor",
    descriptor: [
      { name: "repo_url", label: "repo url", placeholder: "", required: true },
      { name: "vulnerable_ref", label: "vulnerable ref", placeholder: "", required: true },
      { name: "patched_ref", label: "patched ref", placeholder: "", required: true },
    ],
  },
  {
    key: "cve",
    label: "cve",
    group: "n-day",
    mode: "vr-descriptor",
    descriptor: [
      { name: "cve_id", label: "cve id", placeholder: "CVE-2026-1234", required: true },
      { name: "vendor", label: "vendor", placeholder: "" },
    ],
  },
  {
    key: "protocol_capture",
    label: "protocol capture",
    group: "capture",
    mode: "vr-upload",
    file: { accept: ".pcap,.pcapng,.cap", hint: "PCAP / PCAPNG packet capture" },
    descriptor: [
      { name: "protocol", label: "protocol", placeholder: "rtsp" },
    ],
  },
  {
    key: "crash_input",
    label: "crash input",
    group: "capture",
    mode: "vr-upload",
    file: { accept: "", hint: "crash artifact / seed payload" },
    descriptor: [
      { name: "parent_finding_id", label: "parent finding", placeholder: "" },
    ],
  },
  {
    key: "native_binary",
    label: "native binary",
    group: "binary",
    mode: "vr-upload",
    file: { accept: "", hint: "any executable / library" },
    descriptor: [],
  },
  {
    key: "jar",
    label: "jar",
    group: "binary",
    mode: "vr-upload",
    file: { accept: ".jar", hint: "JVM archive" },
    descriptor: [],
  },
  {
    key: "dotnet_assembly",
    label: ".net assembly",
    group: "binary",
    mode: "vr-upload",
    file: { accept: ".dll,.exe", hint: ".dll or .exe assembly" },
    descriptor: [],
  },
  {
    key: "ipa",
    label: "ios ipa",
    group: "mobile",
    mode: "vr-upload",
    file: { accept: ".ipa", hint: "iOS application archive" },
    descriptor: [],
  },
  {
    key: "android_apk",
    label: "android apk",
    group: "mobile",
    mode: "vr-apk",
    file: { accept: ".apk", hint: "runs the APK_DECODE / JADX / STATIC_SUMMARY pipeline" },
    descriptor: [],
  },
  {
    key: "kernel_image",
    label: "kernel image",
    group: "kernel",
    mode: "vr-upload",
    file: { accept: "", hint: "vmlinuz / bzImage / raw image" },
    descriptor: [
      { name: "kernel_version", label: "kernel version", placeholder: "" },
      { name: "arch", label: "arch", placeholder: "x86_64" },
    ],
  },
  {
    key: "kernel_module",
    label: "kernel module",
    group: "kernel",
    mode: "vr-upload",
    file: { accept: ".ko", hint: "loadable kernel module" },
    descriptor: [
      { name: "module_name", label: "module name", placeholder: "" },
    ],
  },
  {
    key: "hypervisor_image",
    label: "hypervisor image",
    group: "kernel",
    mode: "vr-upload",
    file: { accept: "", hint: "hypervisor / vmm binary" },
    descriptor: [
      { name: "hypervisor_kind", label: "kind", placeholder: "kvm" },
      { name: "version", label: "version", placeholder: "" },
    ],
  },
];

const MAL_KINDS: KindSpec[] = [
  {
    key: "source_repo",
    label: "source repo",
    group: "source",
    mode: "mal-source",
    descriptor: [
      { name: "repo_url", label: "repo url", placeholder: "https://github.com/org/proj", required: true },
      { name: "ref", label: "ref / branch", placeholder: "main" },
    ],
  },
  { key: "pe_sample",       label: "pe sample",       group: "sample", mode: "mal-upload", file: { accept: ".exe,.dll,.sys", hint: "windows PE" },     descriptor: [], pathDescriptor: [IDA_PATH] },
  { key: "elf_sample",      label: "elf sample",      group: "sample", mode: "mal-upload", file: { accept: "",                hint: "linux ELF" },     descriptor: [], pathDescriptor: [IDA_PATH] },
  { key: "mach_o_sample",   label: "mach-o sample",   group: "sample", mode: "mal-upload", file: { accept: "",                hint: "macOS mach-o" },  descriptor: [], pathDescriptor: [IDA_PATH] },
  {
    key: "shellcode",
    label: "shellcode",
    group: "sample",
    mode: "mal-upload",
    file: { accept: "", hint: "raw blob" },
    descriptor: [],
    pathDescriptor: [IDA_PATH, { name: "arch", label: "arch", placeholder: "x86 / x64 / arm / arm64" }],
  },
  {
    key: "android_apk",
    label: "android apk",
    group: "sample",
    mode: "mal-upload",
    file: { accept: ".apk", hint: "APK -> android-mcp" },
    descriptor: [],
    pathDescriptor: [{ name: "apk_path", label: "apk path", placeholder: "absolute path of the .apk on the ingestion host", required: true }],
  },
  { key: "dotnet_assembly", label: ".net assembly",   group: "sample", mode: "mal-upload", file: { accept: ".dll,.exe",       hint: ".dll or .exe" },  descriptor: [], pathDescriptor: [IDA_PATH] },
  { key: "script_sample",   label: "script sample",   group: "sample", mode: "mal-upload", file: { accept: "",                hint: "ps1 / py / js / vbs" }, descriptor: [], pathDescriptor: [AUDIT_PATH] },
  { key: "document_sample", label: "document sample", group: "sample", mode: "mal-upload", file: { accept: "",                hint: "doc / xls / pdf carrier" }, descriptor: [], pathDescriptor: [AUDIT_PATH] },
];

const GROUPS_VR: Array<[string, string]> = [
  ["source", "source"],
  ["binary", "binary"],
  ["mobile", "mobile"],
  ["n-day", "cve / n-day"],
  ["capture", "capture"],
  ["kernel", "kernel \u00b7 hv"],
];
const GROUPS_MAL: Array<[string, string]> = [["source", "source"], ["sample", "sample"]];

/* -------------------------------------------------------------------------- *
 * Props
 * -------------------------------------------------------------------------- */

export interface UploadFormProps extends WindowChromeProps {
  module: "vr" | "malware";
  /** Called with the created target after a successful upload / descriptor
   * create. When omitted the window simply reports the success payload; the
   * parent shell also closes on onBack. */
  onDone?: (created: { id: string; display_name: string; kind: string }) => void;
}

/* -------------------------------------------------------------------------- *
 * Component
 * -------------------------------------------------------------------------- */

export default function UploadForm(props: UploadFormProps): JSX.Element {
  const { module, onBack, onMinimize, isFullscreen, onToggleFullscreen, onDone, windowId, title: windowTitle, isFocused, onFocus } = props;
  const kinds = module === "vr" ? VR_KINDS : MAL_KINDS;
  const groups = module === "vr" ? GROUPS_VR : GROUPS_MAL;

  const workspaces = useWorkspaces(module);

  const defaultKind = module === "vr" ? "native_binary" : "pe_sample";
  const [kindKey, setKindKey] = useState<string>(defaultKind);
  const [workspaceId, setWorkspaceId] = useState<string>("");
  const [displayName, setDisplayName] = useState<string>("");
  const [descriptor, setDescriptor] = useState<Record<string, string>>({});
  const [tagsRaw, setTagsRaw] = useState<string>("");
  const [file, setFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Success payload (per-branch: keep raw fields visible so the operator sees
  // the sha256 the server actually stored).
  const [created, setCreated] = useState<null | {
    id: string;
    display_name: string;
    kind: string;
    sha256?: string;
    uploaded_filename?: string;
    apk_path?: string;
    bytes_written?: number;
    enqueue_error?: string | null;
  }>(null);
  const [pendingArchiveTargetId, setPendingArchiveTargetId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Default workspace once the list arrives (idempotent).
  useEffect(() => {
    if (workspaces.data && workspaces.data.length > 0 && workspaceId === "") {
      setWorkspaceId(workspaces.data[0].id);
    }
  }, [workspaces.data, workspaceId]);

  const [malSource, setMalSource] = useState<MalwareSource>("upload");
  const [vrSource, setVrSource] = useState<VRSourceType>("git");
  const [icuhubConnectionId, setIcuHubConnectionId] = useState<string>("");
  const [icuhubRepository, setIcuHubRepository] = useState<string>("");
  const [icuhubRef, setIcuHubRef] = useState<string>("");
  const isVrSource = module === "vr" && kindKey === "source_repo";
  const isSourceRepo = kindKey === "source_repo";
  const sourceConnections = useIcuHubSourceConnections(isSourceRepo && vrSource === "icuhub");
  const selectedSourceConnection = (sourceConnections.data ?? []).find(
    (connection) => connection.id === icuhubConnectionId,
  );
  const sourceConnectionItems = useMemo(
    () => (sourceConnections.data ?? []).map((connection) => ({
      value: connection.id,
      label: `${connection.displayName} · ${connection.kind}`,
    })),
    [sourceConnections.data],
  );
  const baseSpec = kinds.find((k) => k.key === kindKey) ?? kinds[0];
  // Descriptor source swaps the file input for the kind's path fields and
  // routes the submit to POST /malware/targets.
  const spec: KindSpec = isVrSource && vrSource === "archive"
    ? {
        ...baseSpec,
        mode: "vr-upload",
        descriptor: [],
        file: { accept: ".zip,.tar,.tar.gz,.tgz", hint: "bounded source archive" },
      }
    : isSourceRepo && vrSource === "icuhub"
      ? { ...baseSpec, descriptor: [] }
      : module === "malware" && malSource === "descriptor" && baseSpec.key !== "source_repo"
        ? { ...baseSpec, mode: "mal-descriptor", file: undefined, descriptor: baseSpec.pathDescriptor ?? [] }
        : baseSpec;

  const uploadApk = useUploadApkTarget();
  const createVrTarget = useCreateVrTarget();
  const uploadVrBin = useUploadVrBinary();
  const uploadMal = useUploadMalwareTarget();
  const createMal = useCreateMalwareTarget();

  const busy =
    uploadApk.isPending ||
    createVrTarget.isPending ||
    uploadVrBin.isPending ||
    uploadMal.isPending ||
    createMal.isPending;

  const setDescField = (name: string, value: string): void => {
    setDescriptor((d) => ({ ...d, [name]: value }));
  };

  const onPickKind = (k: string): void => {
    setKindKey(k);
    setDescriptor({});
    setVrSource("git");
    setIcuHubConnectionId("");
    setIcuHubRepository("");
    setIcuHubRef("");
    setFile(null);
    setCreated(null);
    setPendingArchiveTargetId(null);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  // Compute submit gating so the button reflects real completeness.
  const descriptorReady = spec.descriptor.every(
    (f) => !f.required || (descriptor[f.name] ?? "").trim() !== "",
  );
  const wantsFile = spec.mode !== "vr-descriptor" && spec.mode !== "mal-descriptor" && spec.mode !== "mal-source";
  const sourceRepositoryError = isSourceRepo && vrSource === "icuhub" && selectedSourceConnection
    ? validateIcuHubRepository(selectedSourceConnection.kind, icuhubRepository)
    : null;
  const sourceRefError = isSourceRepo && vrSource === "icuhub" ? validateIcuHubRef(icuhubRef) : null;
  const icuhubSourceReady = !isSourceRepo || vrSource !== "icuhub" || (
    !sourceConnections.isLoading && selectedSourceConnection !== undefined &&
    sourceRepositoryError === null && sourceRefError === null
  );
  const canSubmit =
    !busy &&
    !workspaces.isLoading &&
    !workspaces.isError &&
    icuhubSourceReady &&
    workspaceId.trim() !== "" &&
    displayName.trim() !== "" &&
    (!wantsFile || file !== null) &&
    descriptorReady;

  const tags = useMemo(
    () =>
      tagsRaw
        .split(",")
        .map((t) => t.trim())
        .filter((t) => t.length > 0),
    [tagsRaw],
  );

  // Convert the submit-gating conditions into named-field WizardShell issues so
  // the shared shell can render the invalid-field summary and disable Finish
  // without a silent bare-disabled control.
  const wsRowsForIssues = workspaces.data ?? [];
  const issues: WizardFieldIssue[] = useMemo(() => {
    if (created) return [];
    const out: WizardFieldIssue[] = [];
    if (workspaces.isError) {
      out.push({ label: "workspace", reason: "workspace registry unavailable -- retry before creating a target" });
    } else if (!workspaces.isLoading) {
      if (wsRowsForIssues.length === 0) {
        out.push({ label: "workspace", reason: "none available -- create one first" });
      } else if (workspaceId.trim() === "") {
        out.push({ label: "workspace", reason: "required" });
      }
    }
    if (displayName.trim() === "") {
      out.push({ label: "display name", reason: "required" });
    }
    if (wantsFile && !file) {
      out.push({
        label: spec.mode === "vr-apk" ? "apk file" : isVrSource && vrSource === "archive" ? "source archive" : "file",
        reason: "pick a file",
      });
    }
    if (isSourceRepo && vrSource === "icuhub") {
      if (sourceConnections.isLoading) out.push({ label: "ICUHUB connections", reason: "loading" });
      else if (!selectedSourceConnection) out.push({ label: "ICUHUB connection", reason: "Select an active source-control connection. If none is listed, connect or reauthorize ICUHUB, then retry." });
      if (sourceRepositoryError) out.push({ label: "ICUHUB repository", reason: sourceRepositoryError });
      if (sourceRefError) out.push({ label: "ICUHUB ref", reason: sourceRefError });
    }
    for (const f of spec.descriptor) {
      if (f.required && (descriptor[f.name] ?? "").trim() === "") {
        out.push({ label: f.label, reason: "required" });
      }
    }
    return out;
    // wsRowsForIssues is derived from workspaces.data each render; workspaces.data
    // is the true dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    created,
    workspaces.data,
    workspaces.isLoading,
    workspaces.isError,
    workspaceId,
    displayName,
    wantsFile,
    file,
    spec,
    descriptor,
    isVrSource,
    isSourceRepo,
    vrSource,
    sourceConnections.isLoading,
    selectedSourceConnection,
    sourceRepositoryError,
    sourceRefError,
  ]);

  const wizardSteps: WizardStepDef[] = useMemo(
    () => [
      {
        id: "upload",
        title: "register target",
        purpose: `pick a ${module} kind, fill the required fields, and submit an upload or descriptor to the backend.`,
      },
    ],
    [module],
  );

  async function onSubmit(): Promise<void> {
    if (!canSubmit) return;
    setError(null);
    setCreated(null);
    let archiveTargetId = pendingArchiveTargetId;
    try {
      if (module === "vr" && spec.mode === "vr-apk" && file) {
        const r = await uploadApk.mutateAsync({
          workspace_id: workspaceId,
          display_name: displayName,
          file,
        });
        setCreated({
          id: r.target_id,
          display_name: displayName,
          kind: spec.key,
          sha256: r.uploaded_sha256,
          uploaded_filename: r.uploaded_filename,
          apk_path: r.apk_path,
          bytes_written: r.bytes_written,
          enqueue_error: r.enqueue_error,
        });
        onDone?.({ id: r.target_id, display_name: displayName, kind: spec.key });
        return;
      }
      if (module === "vr" && spec.mode === "vr-upload" && file) {
        const desc: Record<string, unknown> = {};
        for (const f of spec.descriptor) {
          const v = (descriptor[f.name] ?? "").trim();
          if (v !== "") desc[f.name] = v;
        }
        archiveTargetId = pendingArchiveTargetId ?? (await createVrTarget.mutateAsync({
          workspace_id: workspaceId,
          display_name: displayName,
          kind: spec.key as VRTargetKind,
          descriptor: desc,
          tags,
        })).id;
        setPendingArchiveTargetId(archiveTargetId);
        const u = await uploadVrBin.mutateAsync({ target_id: archiveTargetId, file });
        setPendingArchiveTargetId(null);
        setCreated({
          id: archiveTargetId,
          display_name: displayName,
          kind: spec.key,
          uploaded_filename: u.uploaded_filename,
        });
        onDone?.({ id: archiveTargetId, display_name: displayName, kind: spec.key });
        return;
      }
      if (module === "vr" && spec.mode === "vr-descriptor") {
        let desc: Record<string, unknown> = {};
        if (isVrSource) {
          desc = buildVRSourceDescriptor({
            sourceType: vrSource,
            repoUrl: descriptor.repo_url,
            connection: selectedSourceConnection,
            repository: icuhubRepository,
            ref: vrSource === "icuhub" ? icuhubRef : descriptor.ref,
          });
        } else {
          for (const f of spec.descriptor) {
            const v = (descriptor[f.name] ?? "").trim();
            if (v !== "") desc[f.name] = v;
          }
        }
        const t = await createVrTarget.mutateAsync({
          workspace_id: workspaceId,
          display_name: displayName,
          kind: spec.key as VRTargetKind,
          descriptor: desc,
          tags,
        });
        setCreated({ id: t.id, display_name: displayName, kind: spec.key });
        onDone?.({ id: t.id, display_name: displayName, kind: spec.key });
        return;
      }
      if (module === "malware" && spec.mode === "mal-source") {
        const builtDescriptor = buildVRSourceDescriptor({
          sourceType: vrSource,
          repoUrl: descriptor.repo_url,
          connection: selectedSourceConnection,
          repository: icuhubRepository,
          ref: vrSource === "icuhub" ? icuhubRef : descriptor.ref,
        });
        const descriptorBody: MalwareTargetCreatePayload["descriptor"] = {};
        for (const key of ["repo_url", "ref", "icuhub_connection_id", "icuhub_repository"] as const) {
          const value = builtDescriptor[key];
          if (typeof value === "string") descriptorBody[key] = value;
        }
        const t = await createMal.mutateAsync({
          workspace_id: workspaceId,
          display_name: displayName,
          kind: "source_repo",
          descriptor: descriptorBody,
          tags,
        });
        setCreated({ id: t.id, display_name: t.display_name, kind: t.kind });
        onDone?.({ id: t.id, display_name: t.display_name, kind: t.kind });
        return;
      }
      if (module === "malware" && spec.mode === "mal-upload" && file) {
        const t = await uploadMal.mutateAsync({
          workspace_id: workspaceId,
          display_name: displayName,
          kind: spec.key as MalwareUploadTargetKind,
          sample: file,
          tags,
        });
        setCreated({
          id: t.id,
          display_name: t.display_name,
          kind: t.kind,
          uploaded_filename: t.uploaded_filename ?? undefined,
          enqueue_error: t.enqueue_error,
        });
        onDone?.({ id: t.id, display_name: t.display_name, kind: t.kind });
        return;
      }
      // Path-descriptor malware path: the sample already sits on the
      // ingestion host, so only its path (and shellcode arch) is sent.
      if (module === "malware" && spec.mode === "mal-descriptor") {
        const desc: MalwareTargetCreatePayload["descriptor"] = {};
        for (const f of baseSpec.pathDescriptor ?? []) {
          const v = (descriptor[f.name] ?? "").trim();
          if (v !== "") desc[f.name] = v;
        }
        const t = await createMal.mutateAsync({
          workspace_id: workspaceId,
          display_name: displayName,
          kind: spec.key as MalwareTargetKind,
          descriptor: desc,
          tags,
        });
        setCreated({ id: t.id, display_name: t.display_name, kind: t.kind });
        onDone?.({ id: t.id, display_name: t.display_name, kind: t.kind });
      }
    } catch (err) {
      const msg =
        err && typeof err === "object" && "message" in err
          ? String((err as ApiError).message || "").slice(0, 400)
          : "unknown error";
      setError(archiveTargetId
        ? `Target ${archiveTargetId} was created and will be reused; no duplicate target will be created. ${msg}. Your entries and selected file are preserved.`
        : `${msg}. Your entries and selected file are preserved.`);
    }
  }

  /* ---- render blocks --------------------------------------------------- */

  const kindGrid: ReactNode = (
    <div className="flex flex-col gap-3">
      {groups.map(([g, gl]) => {
        const items = kinds.filter((k) => k.group === g);
        if (items.length === 0) return null;
        return (
          <div key={g}>
            <div className="mb-1.5 text-xs uppercase tracking-widest text-muted-foreground">{gl}</div>
            <div className="grid grid-cols-3 gap-1.5">
              {items.map((k) => {
                const on = k.key === kindKey;
                return (
                  <Button
                    key={k.key}
                    type="button"
                    variant={on ? "default" : "outline"}
                    aria-pressed={on}
                    className="h-auto justify-start px-2 py-2 text-left font-mono text-[13px]"
                    onClick={(): void => onPickKind(k.key)}
                  >
                    {k.label}
                  </Button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );

  const wsRows = workspaces.data ?? [];
  const wsLoading = workspaces.isLoading;
  const wsError = workspaces.isError;

  const basicsBlock: ReactNode = (
    <FieldGroup>
      <Field>
        <div className="flex items-center gap-1.5">
          <FieldLabel htmlFor="upload-workspace">workspace</FieldLabel>
          <FieldHelp text="The workspace this target is filed under. Defaults to the first workspace on the account -- change it if a different team owns this target." />
        </div>
        {wsLoading ? (
          <div className="flex items-center gap-2 text-[13px] text-muted-foreground" role="status"><Spinner aria-label="Loading workspaces" /><span>loading workspaces…</span></div>
        ) : wsError ? (
          <Alert variant="destructive">
            <AlertTitle>Could not load workspaces</AlertTitle>
            <AlertDescription>{apiErrDetail(workspaces.error)} Your entries are preserved.</AlertDescription>
            <Button type="button" variant="outline" size="sm" onClick={() => void workspaces.refetch()}>Retry workspaces</Button>
          </Alert>
        ) : wsRows.length === 0 ? (
          <Empty className="gap-0 border-0 p-3"><EmptyDescription>no workspaces -- create one from {module} · workspaces first</EmptyDescription></Empty>
        ) : (
          <Select value={workspaceId || "__none__"} onValueChange={(value) => setWorkspaceId(value === null || value === "__none__" ? "" : value)} disabled={pendingArchiveTargetId !== null}>
            <SelectTrigger id="upload-workspace" className="w-full" aria-label="workspace"><SelectValue /></SelectTrigger>
            <SelectContent>
              {workspaceId === "" ? <SelectItem value="__none__">select a workspace</SelectItem> : null}
              {wsRows.map((w) => <SelectItem key={w.id} value={w.id}>{w.name} {w.slug ? ` · ${w.slug}` : ""}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </Field>
      <Field>
        <div className="flex items-center gap-1.5">
          <FieldLabel htmlFor="upload-display-name">display name</FieldLabel>
          <FieldHelp text="How this target appears in target lists. Human-readable, no ids." />
        </div>
        <Input id="upload-display-name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="how the row appears in lists" disabled={pendingArchiveTargetId !== null} />
      </Field>
      <Field>
        <FieldLabel htmlFor="upload-tags">tags (comma-separated, optional)</FieldLabel>
        <Input id="upload-tags" value={tagsRaw} onChange={(event) => setTagsRaw(event.target.value)} placeholder="e.g. triage, batch-2026-q3" disabled={pendingArchiveTargetId !== null} />
      </Field>
    </FieldGroup>
  );

  const fileBlock: ReactNode = wantsFile ? (
    <Field>
      <div className="flex items-center gap-1.5">
        <FieldLabel htmlFor="upload-sample-file">{spec.mode === "vr-apk" ? "apk file" : isVrSource && vrSource === "archive" ? "source archive" : "binary / sample"}</FieldLabel>
        <FieldHelp
          text={
            isVrSource && vrSource === "archive"
              ? "The backend verifies the archive digest, member count, uncompressed size, and paths before analysis."
              : spec.mode === "vr-apk"
              ? "The APK to analyze. Uploaded in a single request and the server runs the APK_DECODE / JADX / STATIC_SUMMARY pipeline."
              : spec.mode === "vr-upload"
                ? "The binary the backend stores under this target. The target row is created first, then the file is uploaded to that id."
                : "The sample file. Uploaded in a single request to the malware ingest endpoint."
          }
        />
      </div>
      <Input
        id="upload-sample-file"
        ref={fileInputRef}
        type="file"
        accept={spec.file?.accept ?? ""}
        onChange={(event): void => setFile(event.target.files?.[0] ?? null)}
        className="h-auto py-1.5"
      />
      <span className="text-[13px] text-muted-foreground">
        {spec.file?.hint ?? ""}
        {file ? ` · ${file.name} · ${file.size.toLocaleString()} bytes` : ""}
      </span>
    </Field>
  ) : null;

  const descriptorBlock: ReactNode = spec.descriptor.length > 0 ? (
    <FieldGroup>
      {spec.descriptor.map((f) => (
        <Field key={f.name}>
          <FieldLabel htmlFor={`descriptor-${f.name}`}>{f.label}{f.required ? " · required" : ""}</FieldLabel>
          <Input
            id={`descriptor-${f.name}`}
            value={descriptor[f.name] ?? ""}
            onChange={(event): void => setDescField(f.name, event.target.value)}
            placeholder={f.placeholder}
          />
        </Field>
      ))}
    </FieldGroup>
  ) : null;

  const sourceRepoBlock: ReactNode = isSourceRepo ? (
    <FieldGroup>
      <Field>
        <FieldLabel>source</FieldLabel>
        <RadioGroup
          aria-label={`${module} source repository`}
          className="flex flex-wrap gap-4"
          value={vrSource}
          onValueChange={(value) => {
            if (value !== "git" && value !== "icuhub" && value !== "archive") return;
            setVrSource(value);
            setDescriptor({});
            setFile(null);
            setCreated(null);
            setPendingArchiveTargetId(null);
            setError(null);
            if (fileInputRef.current) fileInputRef.current.value = "";
          }}
        >
          {(module === "vr" ? (["git", "icuhub", "archive"] as const) : (["git", "icuhub"] as const)).map((source) => (
            <div key={source} className="flex items-center gap-2">
              <RadioGroupItem id={`repository-source-${source}`} value={source} disabled={busy} />
              <Label htmlFor={`repository-source-${source}`}>{source === "git" ? "Direct Git" : source === "icuhub" ? "ICUHUB" : "archive"}</Label>
            </div>
          ))}
        </RadioGroup>
      </Field>
      {vrSource === "icuhub" ? (
        <>
          <Field>
            <FieldLabel htmlFor="vr-icuhub-connection">source-control connection · required</FieldLabel>
            {sourceConnections.isLoading ? (
              <div className="flex items-center gap-2 text-[13px]" role="status"><Spinner /><span>loading grant-selected connections…</span></div>
            ) : sourceConnections.isError ? (
              <Alert variant="destructive"><AlertDescription className="flex flex-wrap items-center gap-2"><span className="flex-1">Failed to load active ICUHUB connections.</span><Button type="button" variant="outline" size="sm" onClick={() => void sourceConnections.refetch()}>Retry</Button></AlertDescription></Alert>
            ) : (sourceConnections.data ?? []).length === 0 ? (
              <Empty className="gap-2 border-0 p-3">
                <EmptyDescription>
                  {sourceConnections.accountStatus === "active"
                    ? "No active source-control connections are available for your selected ICUHUB grant. Connect a source in ICUHUB or select an authorized grant, then retry."
                    : "ICUHUB is not connected or its authorization is no longer active. Connect or reauthorize ICUHUB, then retry."}
                </EmptyDescription>
                <div className="flex flex-wrap justify-center gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => { window.location.assign("/?settings=icuhub"); }}>Connect or reauthorize ICUHUB</Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => void sourceConnections.refetch()}>Retry</Button>
                </div>
              </Empty>
            ) : (
              <Select items={sourceConnectionItems} value={icuhubConnectionId || null} onValueChange={(value) => {
                setIcuHubConnectionId(value ?? "");
                setIcuHubRepository("");
              }}>
                <SelectTrigger id="vr-icuhub-connection" aria-label="ICUHUB source connection"><SelectValue placeholder="select a connection" /></SelectTrigger>
                <SelectContent>
                  {(sourceConnections.data ?? []).map((connection) => (
                    <SelectItem key={connection.id} value={connection.id}>{connection.displayName} · {connection.kind}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
          {selectedSourceConnection && selectedSourceConnection.kind !== "generic_git" ? (
            <Field>
              <FieldLabel htmlFor="vr-icuhub-repository">{repositorySemantics(selectedSourceConnection.kind).label} · required</FieldLabel>
              <Input
                id="vr-icuhub-repository"
                value={icuhubRepository}
                placeholder={repositorySemantics(selectedSourceConnection.kind).placeholder}
                onChange={(event) => setIcuHubRepository(event.target.value)}
              />
            </Field>
          ) : null}
          <Field>
            <FieldLabel htmlFor="vr-icuhub-ref">ref / branch / commit · optional</FieldLabel>
            <Input id="vr-icuhub-ref" value={icuhubRef} placeholder="main" onChange={(event) => setIcuHubRef(event.target.value)} />
          </Field>
        </>
      ) : null}
    </FieldGroup>
  ) : null;

  const onPickSource = (s: MalwareSource): void => {
    setMalSource(s);
    setDescriptor({});
    setFile(null);
    setCreated(null);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const sourceBlock: ReactNode =
    module === "malware" && !isSourceRepo ? (
      <Field>
        <div className="flex items-center gap-1.5">
          <FieldLabel>sample source</FieldLabel>
          <FieldHelp text="Upload sends the file to the malware ingest endpoint. Path descriptor creates the target from a sample already on the ingestion host: binary kinds name a path the IDA MCP can read, script and document kinds a path audit-mcp can read, APKs the .apk path." />
        </div>
        <RadioGroup
          aria-label="sample source"
          className="flex gap-4"
          value={malSource}
          onValueChange={(value) => { if (value === "upload" || value === "descriptor") onPickSource(value); }}
        >
          {(["upload", "descriptor"] as const).map((s) => (
            <div key={s} className="flex items-center gap-2">
              <RadioGroupItem id={`sample-source-${s}`} value={s} disabled={busy} />
              <Label htmlFor={`sample-source-${s}`}>{MAL_SOURCE_LABEL[s]}</Label>
            </div>
          ))}
        </RadioGroup>
      </Field>
    ) : null;

  const kindLabel = spec.label;
  const title = `${module} \u00b7 upload target`;

  const statusStrip = (
    <>
      <span className="flex items-center bg-primary px-3 font-bold tracking-widest text-primary-foreground">
        {title}
      </span>
      <span className="flex items-center px-3 tracking-wide text-muted-foreground normal-case">
        {spec.mode === "vr-apk"
          ? "single-shot POST /vr/targets/upload-apk"
          : spec.mode === "vr-upload"
            ? "POST /vr/targets → POST /vr/targets/{id}/upload"
            : spec.mode === "vr-descriptor"
              ? "POST /vr/targets (descriptor only)"
              : spec.mode === "mal-source"
                ? "POST /malware/targets (source repository descriptor)"
                : spec.mode === "mal-descriptor"
                ? "POST /malware/targets (path descriptor)"
                : "single-shot POST /malware/targets/upload"}
      </span>
      <span className="flex-1" />
    </>
  );

  return (
    <ConsoleWindow
      id={windowId}
      kind="page"
      title={windowTitle}
      isFullscreen={isFullscreen}
      isFocused={isFocused}
      onFocus={onFocus}
      onClose={onBack}
      onMinimize={onMinimize}
      onToggleFullscreen={onToggleFullscreen}
      footerExtras={statusStrip}
    >
      <WizardShell
        heading={title}
        steps={wizardSteps}
        current={0}
        issues={issues}
        onBack={onBack}
        onNext={(): void => {
          /* single-step wizard: primary is Finish, Next is never rendered */
        }}
        onFinish={(): void => void onSubmit()}
        backLabel={created ? "close" : "cancel"}
        finishLabel={pendingArchiveTargetId ? "retry upload" : spec.mode === "vr-descriptor" || spec.mode === "mal-descriptor" || spec.mode === "mal-source" ? "create target" : "upload"}
        busy={busy}
        error={error}
        onRetry={(): void => void onSubmit()}
        showPrimary={!created}
      >
      <main className="flex min-h-0 flex-1 gap-2.5 p-3">
        {/* LEFT: kind grid */}
        <div className="flex min-h-0 flex-1 basis-[44%] flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground">
          <div className="flex h-9 shrink-0 items-center gap-2.5 border-b border-border bg-muted/50 px-3 font-mono text-xs uppercase tracking-widest text-muted-foreground">
            <span className="text-foreground">kind</span>
            <FieldHelp text="What shape of target this is. The kind picks the upload endpoint and which extra descriptor fields the form asks for." />
            <span className="flex-1" />
            <span className="normal-case tracking-wide text-muted-foreground">{module}</span>
          </div>
          <div className="min-h-0 flex-1 overflow-auto px-3.5 py-3">
            {kindGrid}
          </div>
        </div>

        {/* RIGHT: basics + kind-specific inputs + submit */}
        <div className="flex min-h-0 flex-1 basis-[56%] flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground">
          <div className="flex h-9 shrink-0 items-center gap-2.5 border-b border-border bg-muted/50 px-3 font-mono text-xs uppercase tracking-widest text-muted-foreground">
            <span className="text-foreground">{created ? "created" : "target"}</span>
            <span className="flex-1" />
            <span className="normal-case tracking-wide text-muted-foreground">{kindLabel}</span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-auto p-3.5">
            {sourceBlock}
            {sourceRepoBlock}
            {basicsBlock}
            {fileBlock}
            {descriptorBlock}

            {pendingArchiveTargetId && !created ? (
              <Alert>
                <AlertTitle>target created · archive upload incomplete</AlertTitle>
                <AlertDescription>
                  Retry uploads to target <span className="break-all font-medium">{pendingArchiveTargetId}</span>. Creating a duplicate is not necessary.
                </AlertDescription>
              </Alert>
            ) : null}

            {created ? (
              <Alert>
                <AlertTitle>{created.enqueue_error ? "Target created; ingestion not queued" : "Target created; ingestion queued"}</AlertTitle>
                <AlertDescription>
                  {created.enqueue_error ? <p className="mb-2 text-destructive">The target was saved, but ingestion could not be queued. Correct the queue problem, then retry ingestion from the target detail before starting another upload.</p> : null}
                  <div className="grid grid-cols-[120px_1fr] gap-x-2.5 gap-y-1 text-[13px]">
                    <span className="text-muted-foreground">id</span><span className="break-all text-foreground">{created.id}</span>
                    <span className="text-muted-foreground">name</span><span className="text-foreground">{created.display_name}</span>
                    <span className="text-muted-foreground">kind</span><span className="text-foreground">{created.kind}</span>
                    {created.uploaded_filename ? <><span className="text-muted-foreground">uploaded</span><span className="break-all text-foreground">{created.uploaded_filename}</span></> : null}
                    {created.sha256 ? <><span className="text-muted-foreground">sha256</span><span className="break-all text-foreground">{created.sha256}</span></> : null}
                    {created.apk_path ? <><span className="text-muted-foreground">apk path</span><span className="break-all text-foreground">{created.apk_path}</span></> : null}
                    {typeof created.bytes_written === "number" ? <><span className="text-muted-foreground">bytes</span><span className="text-foreground">{created.bytes_written.toLocaleString()}</span></> : null}
                    {created.enqueue_error ? <><span className="text-destructive">enqueue error</span><span className="break-words text-destructive">{created.enqueue_error}</span></> : null}
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}

          </div>
        </div>
      </main>
      </WizardShell>
    </ConsoleWindow>
  );
}
