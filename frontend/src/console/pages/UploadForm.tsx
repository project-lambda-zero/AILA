/**
 * UploadForm -- honest multipart target-upload window for the VR and malware
 * modules. Opens as a bespoke registry page (`vr:new-target` /
 * `malware:new-target`) and drives creation via the three upload endpoints:
 *
 *   VR android_apk           POST /vr/targets/upload-apk        (single-shot)
 *   VR file-binary kinds     POST /vr/targets  ->  POST /vr/targets/{id}/upload
 *   VR descriptor kinds      POST /vr/targets                    (JSON only)
 *   Malware file sample kinds POST /malware/targets/upload        (single-shot)
 *   Malware source/path descriptor POST /malware/targets          (JSON only)
 *
 * Malware targets pick a sample source: a file upload, or a path descriptor
 * naming a sample the ingestion service can already read. Source-repository
 * targets in either module accept a direct Git descriptor; god-tier operators
 * can instead select an active ICUHUB SCM connection through AILA. VR retains
 * source-archive upload as a third, mutually exclusive source mode.
 *
 * The kind picker drives which body a submit builds. File kinds render a real
 * `<input type=file>` and disable submit until a file is picked; descriptor
 * kinds render typed scalar inputs and post a JSON descriptor. There is no
 * raw-JSON editor and no fabricated payload -- every field maps 1:1 to a
 * declared Pydantic field on the corresponding Create model.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, JSX, ReactNode } from "react";

import type { ApiError } from "../../api/client";
import { useIsGodTierAdmin } from "../../api/admin";
import { useIcuHubConnections } from "../../api/icuhub";
import type { IcuHubScmConnectionKind } from "../../api/icuhub";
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
  SourceRepoDescriptor,
  VRTargetKind,
} from "../../api/intake";
import type { WindowChromeProps } from "../contract";
import { css } from "../css";
import { ConsoleWindow } from "../window";
import { Panel } from "../ui";
import { StructuredValue } from "./StructuredValue";
import { WizardShell, FieldError, FieldHelp, WizardSummaryList, fieldCol, inputStyle, labelStyle, selectStyle } from "../wizards";
import type { WizardFieldIssue, WizardStepDef, WizardSummaryItem } from "../wizards";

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
  | "vr-source"      // archive: vr-upload flow; no archive: POST /vr/targets with repo_url
  | "vr-descriptor"  // POST /vr/targets  (JSON only)
  | "mal-upload"     // POST /malware/targets/upload
  | "mal-source"     // POST /malware/targets  (source repo descriptor)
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

type ScmSourceMode = "git" | "icuhub" | "archive";

const SCM_SOURCE_LABEL: Record<ScmSourceMode, string> = {
  git: "direct Git URL",
  icuhub: "ICUHUB SCM connection",
  archive: "source archive",
};

const SCM_CONNECTION_KINDS: readonly IcuHubScmConnectionKind[] = [
  "generic_git",
  "github",
  "github_enterprise_server",
  "gitlab",
  "gitlab_self_managed",
];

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
    mode: "vr-source",
    file: {
      accept: ".zip,.tar.gz,.tgz,.tar",
      hint: "source archive of a git repo (zip / tar.gz / tar); or leave empty and give a repo url",
    },
    descriptor: [
      { name: "repo_url", label: "repo url", placeholder: "https://github.com/org/proj (required without an archive)", required: true },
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
  const [step, setStep] = useState(0);

  const workspaces = useWorkspaces(module);
  const godTier = useIsGodTierAdmin();

  const defaultKind = module === "vr" ? "native_binary" : "pe_sample";
  const [kindKey, setKindKey] = useState<string>(defaultKind);
  const [workspaceId, setWorkspaceId] = useState<string>("");
  const [displayName, setDisplayName] = useState<string>("");
  const [descriptor, setDescriptor] = useState<Record<string, string>>({});
  const [scmSourceMode, setScmSourceMode] = useState<ScmSourceMode>("git");
  const [icuhubConnectionId, setIcuHubConnectionId] = useState("");
  const [icuhubRepository, setIcuHubRepository] = useState("");
  const [tagsRaw, setTagsRaw] = useState<string>("");
  const [file, setFile] = useState<File | null>(null);
  const [pendingVrUploadId, setPendingVrUploadId] = useState<string | null>(null);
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
  const [error, setError] = useState<string | null>(null);

  // Default workspace once the list arrives (idempotent).
  useEffect(() => {
    if (workspaces.data && workspaces.data.length > 0 && workspaceId === "") {
      setWorkspaceId(workspaces.data[0].id);
    }
  }, [workspaces.data, workspaceId]);

  const [malSource, setMalSource] = useState<MalwareSource>("upload");
  const baseSpec = kinds.find((k) => k.key === kindKey) ?? kinds[0];
  // Descriptor source swaps the file input for the kind's path fields and
  // routes the submit to POST /malware/targets.
  const spec: KindSpec =
    module === "malware" && malSource === "descriptor" && baseSpec.key !== "source_repo"
      ? { ...baseSpec, mode: "mal-descriptor", file: undefined, descriptor: baseSpec.pathDescriptor ?? [] }
      : baseSpec;

  const sourceRepo = baseSpec.key === "source_repo";
  const scmConnections = useIcuHubConnections(godTier && sourceRepo);
  const activeScmConnections = useMemo(
    () => (scmConnections.data ?? []).filter(
      (connection) => connection.status === "active" && SCM_CONNECTION_KINDS.some((kind) => kind === connection.kind),
    ),
    [scmConnections.data],
  );
  const selectedScmConnection = activeScmConnections.find((connection) => connection.id === icuhubConnectionId);
  const godScmSource = godTier && sourceRepo;
  const icuhubSource = godScmSource && scmSourceMode === "icuhub";
  const archiveSource = module === "vr" && godScmSource && scmSourceMode === "archive";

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
    setDescriptor((current) => ({ ...current, [name]: value }));
  };
  const descriptorFieldId = (name: string): string => `upload-descriptor-${name.replace(/[^A-Za-z0-9_-]/g, "-")}`;

  const onPickKind = (k: string): void => {
    setKindKey(k);
    setDescriptor({});
    setScmSourceMode("git");
    setIcuHubConnectionId("");
    setIcuHubRepository("");
    setFile(null);
    setPendingVrUploadId(null);
    setCreated(null);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  // Compute submit gating so the button reflects real completeness. Non-god-tier
  // VR keeps the legacy optional-archive/direct-URL form. God-tier operators
  // choose exactly one source so archive, direct Git, and ICUHUB fields cannot
  // produce an ambiguous descriptor.
  const archiveSelected = archiveSource || (!godScmSource && spec.mode === "vr-source" && file !== null);
  const visibleDescriptorFields = godScmSource && scmSourceMode !== "git" ? [] : spec.descriptor;
  const isRequiredField = (f: DescField): boolean => f.required === true && !archiveSelected;
  const descriptorReady = visibleDescriptorFields.every(
    (f) => !isRequiredField(f) || (descriptor[f.name] ?? "").trim() !== "",
  );
  const icuhubReady = !icuhubSource || Boolean(
    selectedScmConnection && (selectedScmConnection.kind === "generic_git" || icuhubRepository.trim() !== ""),
  );
  const showsFile = godScmSource
    ? module === "vr" && archiveSource
    : spec.mode !== "vr-descriptor" && spec.mode !== "mal-descriptor" && spec.mode !== "mal-source";
  const wantsFile = showsFile && (godScmSource || spec.mode !== "vr-source");
  const canSubmit =
    step === 2 &&
    !busy &&
    workspaceId.trim() !== "" &&
    displayName.trim() !== "" &&
    (!wantsFile || file !== null) &&
    descriptorReady &&
    icuhubReady;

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
  const detailIssues: WizardFieldIssue[] = useMemo(() => {
    if (created) return [];
    const out: WizardFieldIssue[] = [];
    if (workspaces.isError) {
      out.push({ label: "Workspace", reason: "could not load; retry the workspace request", fieldId: "upload-workspace" });
    } else if (!workspaces.isLoading) {
      if (wsRowsForIssues.length === 0) {
        out.push({ label: "Workspace", reason: "none available; create one first", fieldId: "upload-workspace" });
      } else if (workspaceId.trim() === "") {
        out.push({ label: "Workspace", reason: "choose a workspace", fieldId: "upload-workspace" });
      }
    }
    if (displayName.trim() === "") {
      out.push({ label: "Display name", reason: "enter a human-readable target name", fieldId: "upload-display-name" });
    }
    if (wantsFile && !file) {
      out.push({
        label: spec.mode === "vr-apk" ? "APK file" : "File",
        reason: "choose a file to upload",
        fieldId: "upload-file",
      });
    }
    for (const f of visibleDescriptorFields) {
      if (isRequiredField(f) && (descriptor[f.name] ?? "").trim() === "") {
        out.push({ label: f.label, reason: "enter a value", fieldId: `upload-descriptor-${f.name.replace(/[^A-Za-z0-9_-]/g, "-")}` });
      }
    }
    if (icuhubSource) {
      if (!selectedScmConnection) {
        out.push({ label: "ICUHUB SCM connection", reason: "select an active connection", fieldId: "upload-icuhub-connection" });
      } else if (selectedScmConnection.kind !== "generic_git" && icuhubRepository.trim() === "") {
        out.push({ label: "ICUHUB repository", reason: "enter owner/repository or group/project", fieldId: "upload-icuhub-repository" });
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
    godScmSource,
    scmSourceMode,
    archiveSelected,
    icuhubSource,
    selectedScmConnection,
    icuhubRepository,
  ]);

  const issues = step === 1 ? detailIssues : [];
  const wizardSteps: WizardStepDef[] = useMemo(
    () => [
      {
        id: "kind",
        title: "Choose target kind",
        purpose: `Choose the ${module} target kind. This determines the source fields and ingestion endpoint.`,
      },
      {
        id: "details",
        title: "Describe the target",
        purpose: "Name the target, choose its workspace and source, and provide the required descriptor fields.",
      },
      {
        id: "review",
        title: "Review and create",
        purpose: "Check the exact target and source before starting the upload or descriptor creation.",
      },
    ],
    [module],
  );

  async function onSubmit(): Promise<void> {
    if (!canSubmit) return;
    setError(null);
    setCreated(null);

    const sourceDesc: SourceRepoDescriptor = {};
    if (sourceRepo && !archiveSelected) {
      if (icuhubSource && selectedScmConnection) {
        sourceDesc.icuhub_connection_id = selectedScmConnection.id;
        if (selectedScmConnection.kind !== "generic_git") {
          sourceDesc.icuhub_repository = icuhubRepository.trim();
        }
        const ref = (descriptor.ref ?? "").trim();
        if (ref) sourceDesc.ref = ref;
      } else {
        for (const f of visibleDescriptorFields) {
          const value = (descriptor[f.name] ?? "").trim();
          if (value === "") continue;
          if (f.name === "repo_url") sourceDesc.repo_url = value;
          if (f.name === "ref") sourceDesc.ref = value;
        }
      }
    }

    let targetIdForUpload = pendingVrUploadId;
    const ensureVrUploadTarget = async (desc: Record<string, unknown>): Promise<string> => {
      if (targetIdForUpload) return targetIdForUpload;
      const createdTarget = await createVrTarget.mutateAsync({
        workspace_id: workspaceId,
        display_name: displayName,
        kind: spec.key as VRTargetKind,
        descriptor: desc,
        tags,
      });
      targetIdForUpload = createdTarget.id;
      setPendingVrUploadId(createdTarget.id);
      return createdTarget.id;
    };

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
        const targetId = await ensureVrUploadTarget(desc);
        const upload = await uploadVrBin.mutateAsync({ target_id: targetId, file });
        setPendingVrUploadId(null);
        setCreated({
          id: targetId,
          display_name: displayName,
          kind: spec.key,
          uploaded_filename: upload.uploaded_filename,
        });
        onDone?.({ id: targetId, display_name: displayName, kind: spec.key });
        return;
      }
      if (module === "vr" && spec.mode === "vr-source" && file) {
        // The archive is the source; create with an empty descriptor so the
        // backend does not start an ingestion against a missing source.
        const targetId = await ensureVrUploadTarget({});
        const upload = await uploadVrBin.mutateAsync({ target_id: targetId, file });
        setPendingVrUploadId(null);
        setCreated({
          id: targetId,
          display_name: displayName,
          kind: spec.key,
          uploaded_filename: upload.uploaded_filename,
        });
        onDone?.({ id: targetId, display_name: displayName, kind: spec.key });
        return;
      }
      if (module === "vr" && (spec.mode === "vr-descriptor" || spec.mode === "vr-source")) {
        const desc: Record<string, unknown> = spec.mode === "vr-source" ? { ...sourceDesc } : {};
        if (spec.mode === "vr-descriptor") {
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
      if (module === "malware" && spec.mode === "mal-upload" && file) {
        const t = await uploadMal.mutateAsync({
          workspace_id: workspaceId,
          display_name: displayName,
          kind: spec.key as Exclude<MalwareTargetKind, "source_repo">,
          sample: file,
          tags,
        });
        setCreated({
          id: t.id,
          display_name: t.display_name,
          kind: t.kind,
          uploaded_filename: t.uploaded_filename ?? undefined,
        });
        onDone?.({ id: t.id, display_name: t.display_name, kind: t.kind });
        return;
      }
      if (module === "malware" && spec.mode === "mal-source") {
        const t = await createMal.mutateAsync({
          workspace_id: workspaceId,
          display_name: displayName,
          kind: "source_repo",
          descriptor: { ...sourceDesc },
          tags,
        });
        setCreated({ id: t.id, display_name: t.display_name, kind: t.kind });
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
      setError(`${targetIdForUpload ? "Could not upload the target file" : "Could not create the target"}: ${msg}. ${targetIdForUpload ? `Target ${targetIdForUpload} was already created; Retry upload reuses that record. ` : ""}Your entries and selected file are preserved.`);
    }
  }

  /* ---- render blocks --------------------------------------------------- */

  const kindGrid: ReactNode = (
    <div style={css("display:flex;flex-direction:column;gap:11px;")}>
      {groups.map(([g, gl]) => {
        const items = kinds.filter((k) => k.group === g);
        if (items.length === 0) return null;
        return (
          <div key={g}>
            <div
              style={css(
                "font-size:14px;font-weight:600;color:var(--text-primary);margin-bottom:8px;",
              )}
            >
              {gl}
            </div>
            <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:8px;")}>
              {items.map((k) => {
                const on = k.key === kindKey;
                return (
                  <button
                    key={k.key}
                    type="button"
                    aria-pressed={on}
                    onClick={(): void => onPickKind(k.key)}
                    style={css(
                      `min-height:44px;padding:10px 12px;text-align:left;font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;color:${
                        on ? "var(--accent)" : "var(--text-primary)"
                      };background:${
                        on ? "color-mix(in srgb,var(--accent) 10%,transparent)" : "var(--surface-card)"
                      };border:1px solid ${
                        on ? "var(--accent)" : "var(--border-soft)"
                      };border-radius:2px;cursor:pointer;`,
                    )}
                  >
                    {k.label}
                  </button>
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
  const issueFor = (fieldId: string): string | undefined => detailIssues.find((issue) => issue.fieldId === fieldId)?.reason;

  const basicsBlock: ReactNode = (
    <div style={css("display:flex;flex-direction:column;gap:14px;")}>
      <div style={fieldCol}>
        <span style={css("display:flex;align-items:center;gap:6px;")}>
          <label htmlFor="upload-workspace" style={labelStyle}>Workspace</label>
          <FieldHelp label="About the target workspace" text="The workspace this target is filed under. Change it if a different team owns this target." />
        </span>
        {wsLoading ? (
          <span role="status" style={css("font-size:14px;color:var(--text-muted);")}>Loading workspaces…</span>
        ) : wsError ? (
          <span role="alert" style={css("font-size:14px;color:var(--status-warn);")}>Could not load workspaces. <button type="button" onClick={() => void workspaces.refetch()} style={css("min-height:32px;border:0;background:transparent;color:inherit;font-size:14px;text-decoration:underline;cursor:pointer;")}>Retry loading workspaces</button></span>
        ) : wsRows.length === 0 ? (
          <span style={css("font-size:14px;color:var(--text-muted);")}>No workspaces are available. Create one from {module} → Workspaces first.</span>
        ) : (
          <select
            id="upload-workspace"
            value={workspaceId}
            aria-invalid={Boolean(issueFor("upload-workspace"))}
            aria-describedby={issueFor("upload-workspace") ? "upload-workspace-error" : undefined}
            onChange={(event: ChangeEvent<HTMLSelectElement>): void => setWorkspaceId(event.target.value)}
            style={selectStyle}
          >
            {wsRows.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}{workspace.slug ? ` · ${workspace.slug}` : ""}</option>)}
          </select>
        )}
        <FieldError fieldId="upload-workspace" message={issueFor("upload-workspace")} />
      </div>
      <div style={fieldCol}>
        <span style={css("display:flex;align-items:center;gap:6px;")}>
          <label htmlFor="upload-display-name" style={labelStyle}>Display name</label>
          <FieldHelp label="About the display name" text="How this target appears in target lists. Use a human-readable name rather than an ID." />
        </span>
        <input
          id="upload-display-name"
          value={displayName}
          onChange={(event): void => setDisplayName(event.target.value)}
          placeholder="How the target appears in lists"
          aria-invalid={Boolean(issueFor("upload-display-name"))}
          aria-describedby={issueFor("upload-display-name") ? "upload-display-name-error" : undefined}
          style={inputStyle}
        />
        <FieldError fieldId="upload-display-name" message={issueFor("upload-display-name")} />
      </div>
      <div style={fieldCol}>
        <label htmlFor="upload-tags" style={labelStyle}>Tags (comma-separated, optional)</label>
        <input id="upload-tags" value={tagsRaw} onChange={(event): void => setTagsRaw(event.target.value)} placeholder="triage, batch-2026-q3" style={inputStyle} />
      </div>
    </div>
  );

  const fileBlock: ReactNode = showsFile ? (
    <div style={fieldCol}>
      <span style={css("display:flex;align-items:center;gap:6px;")}>
        <label htmlFor="upload-file" style={labelStyle}>
          {spec.mode === "vr-apk" ? "APK file" : spec.mode === "vr-source" ? "Source archive" : "Binary or sample"}
        </label>
        <FieldHelp
          label="About the target file"
          text={
            spec.mode === "vr-apk"
              ? "The APK to analyze. Uploaded in a single request before the server runs the APK analysis pipeline."
              : spec.mode === "vr-upload"
                ? "The binary stored under this target. The target row is created first, then the file is uploaded to that ID."
                : spec.mode === "vr-source"
                  ? archiveSource
                    ? "Required for archive source mode. The archive is extracted on the shared staging volume and becomes the target source."
                    : "Optional. Without an archive, the ingestion service clones the repository URL."
                  : "The sample file uploaded to the malware ingest endpoint."
          }
        />
      </span>
      <input
        id="upload-file"
        ref={fileInputRef}
        type="file"
        accept={spec.file?.accept ?? ""}
        aria-invalid={Boolean(issueFor("upload-file"))}
        aria-describedby={issueFor("upload-file") ? "upload-file-error upload-file-hint" : "upload-file-hint"}
        onChange={(event): void => setFile(event.target.files?.[0] ?? null)}
        style={css("box-sizing:border-box;width:100%;max-width:100%;min-height:44px;background:var(--surface-sunk);border:1px solid var(--border-soft);padding:8px;color:var(--text-primary);font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;border-radius:3px;")}
      />
      <span id="upload-file-hint" style={css("font-size:12px;color:var(--text-muted);overflow-wrap:anywhere;")}>
        {archiveSource ? "Source archive of a Git repository (ZIP, TAR.GZ, or TAR); required for archive source mode" : spec.file?.hint ?? ""}
        {file ? ` · ${file.name} · ${file.size.toLocaleString()} bytes` : ""}
      </span>
      <FieldError fieldId="upload-file" message={issueFor("upload-file")} />
    </div>
  ) : null;

  const descriptorBlock: ReactNode = visibleDescriptorFields.length > 0 ? (
    <div style={css("display:flex;flex-direction:column;gap:12px;")}>
      {visibleDescriptorFields.map((field) => {
        const fieldId = descriptorFieldId(field.name);
        const issue = issueFor(fieldId);
        return (
          <div key={field.name} style={fieldCol}>
            <label htmlFor={fieldId} style={labelStyle}>{field.label}{field.required ? " (required)" : ""}</label>
            <input
              id={fieldId}
              type={field.name.toLowerCase().includes("password") ? "password" : "text"}
              value={descriptor[field.name] ?? ""}
              onChange={(event): void => setDescField(field.name, event.target.value)}
              placeholder={field.placeholder}
              aria-invalid={Boolean(issue)}
              aria-describedby={issue ? `${fieldId}-error` : undefined}
              style={inputStyle}
            />
            <FieldError fieldId={fieldId} message={issue} />
          </div>
        );
      })}
    </div>
  ) : null;

  const onPickScmSource = (mode: ScmSourceMode): void => {
    setScmSourceMode(mode);
    setDescriptor({});
    setFile(null);
    setPendingVrUploadId(null);
    setCreated(null);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const scmSourceBlock: ReactNode = godScmSource ? (
    <div role="group" aria-label="repository source" style={css("display:flex;flex-direction:column;gap:6px;")}>
      <span style={css("display:flex;align-items:center;gap:6px;")}>
        <span style={labelStyle}>Repository source</span>
        <FieldHelp text="Direct Git preserves the existing ingestion flow. ICUHUB materializes the selected ref through AILA without exposing connection credentials to the browser. VR can still upload a source archive." />
      </span>
      <div style={css("display:flex;flex-wrap:wrap;gap:6px;")}>
        {(module === "vr" ? ["git", "icuhub", "archive"] as const : ["git", "icuhub"] as const).map((mode) => {
          const on = scmSourceMode === mode;
          return (
            <button
              key={mode}
              type="button"
              aria-pressed={on}
              disabled={busy}
              onClick={(): void => onPickScmSource(mode)}
              style={css(
                `min-height:44px;padding:8px 12px;font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;color:${
                  on ? "var(--accent)" : "var(--text-primary)"
                };background:${
                  on ? "color-mix(in srgb,var(--accent) 10%,transparent)" : "var(--surface-card)"
                };border:1px solid ${on ? "var(--accent)" : "var(--border-soft)"};border-radius:2px;cursor:pointer;`,
              )}
            >
              {SCM_SOURCE_LABEL[mode]}
            </button>
          );
        })}
      </div>
    </div>
  ) : null;

  const icuhubSourceBlock: ReactNode = icuhubSource ? (
    <div style={css("display:flex;flex-direction:column;gap:12px;border:1px solid var(--border-soft);border-radius:4px;padding:12px;")}>
      <div style={fieldCol}>
        <label htmlFor="upload-icuhub-connection" style={labelStyle}>Active ICUHUB SCM connection (required)</label>
        <select
          id="upload-icuhub-connection"
          value={icuhubConnectionId}
          disabled={busy || scmConnections.isLoading || scmConnections.isError || activeScmConnections.length === 0}
          aria-invalid={Boolean(issueFor("upload-icuhub-connection"))}
          aria-describedby={issueFor("upload-icuhub-connection") ? "upload-icuhub-connection-error" : undefined}
          onChange={(event): void => {
            setIcuHubConnectionId(event.target.value);
            setIcuHubRepository("");
          }}
          style={selectStyle}
        >
          <option value="">Select a connection</option>
          {activeScmConnections.map((connection) => <option key={connection.id} value={connection.id}>{connection.display_name} · {connection.kind}</option>)}
        </select>
        <FieldError fieldId="upload-icuhub-connection" message={issueFor("upload-icuhub-connection")} />
      </div>
      {scmConnections.isLoading ? <span role="status" style={css("font-size:14px;color:var(--text-muted);")}>Loading connections through AILA…</span> : null}
      {scmConnections.isError ? <span role="alert" style={css("font-size:14px;color:var(--status-warn);")}>Could not load ICUHUB connections. Direct Git remains available. <button type="button" onClick={() => void scmConnections.refetch()} style={css("min-height:32px;border:0;background:transparent;color:inherit;font-size:14px;text-decoration:underline;cursor:pointer;")}>Retry connections</button></span> : null}
      {!scmConnections.isLoading && !scmConnections.isError && activeScmConnections.length === 0 ? <span style={css("font-size:14px;color:var(--text-muted);")}>No active SCM connections. Create one in Admin → ICUHUB or use direct Git.</span> : null}
      {selectedScmConnection && selectedScmConnection.kind !== "generic_git" ? (
        <div style={fieldCol}>
          <label htmlFor="upload-icuhub-repository" style={labelStyle}>{selectedScmConnection.kind.startsWith("gitlab") ? "Group / project" : "Owner / repository"} (required)</label>
          <input
            id="upload-icuhub-repository"
            value={icuhubRepository}
            onChange={(event): void => setIcuHubRepository(event.target.value)}
            placeholder={selectedScmConnection.kind.startsWith("gitlab") ? "group/project" : "owner/repository"}
            aria-invalid={Boolean(issueFor("upload-icuhub-repository"))}
            aria-describedby={issueFor("upload-icuhub-repository") ? "upload-icuhub-repository-error" : undefined}
            style={inputStyle}
          />
          <FieldError fieldId="upload-icuhub-repository" message={issueFor("upload-icuhub-repository")} />
        </div>
      ) : null}
      {selectedScmConnection?.kind === "generic_git" ? <span style={css("font-size:12px;color:var(--text-muted);")}>The connection’s fixed HTTPS clone URL is used; no repository path is sent.</span> : null}
      <div style={fieldCol}>
        <label htmlFor="upload-icuhub-ref" style={labelStyle}>Ref override (branch, tag, or commit)</label>
        <input id="upload-icuhub-ref" value={descriptor.ref ?? ""} onChange={(event): void => setDescField("ref", event.target.value)} placeholder={selectedScmConnection?.kind === "generic_git" ? "Connection default when blank" : "Vendor default when blank"} style={inputStyle} />
      </div>
      <span style={css("font-size:12px;color:var(--text-muted);")}>Browser → AILA → ICUHUB. The descriptor carries only the connection ID, repository when required, and ref.</span>
    </div>
  ) : null;

  const onPickSource = (s: MalwareSource): void => {
    setMalSource(s);
    setDescriptor({});
    setFile(null);
    setPendingVrUploadId(null);
    setCreated(null);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const sourceBlock: ReactNode =
    module === "malware" && !sourceRepo ? (
      <div role="group" aria-label="sample source" style={css("display:flex;flex-direction:column;gap:6px;")}>
        <span style={css("display:flex;align-items:center;gap:6px;")}>
          <span style={labelStyle}>Sample source</span>
          <FieldHelp text="Upload sends the file to the malware ingest endpoint. Path descriptor creates the target from a sample already on the ingestion host: binary kinds name a path the IDA MCP can read, script and document kinds a path audit-mcp can read, APKs the .apk path." />
        </span>
        <div style={css("display:flex;gap:6px;")}>
          {(["upload", "descriptor"] as const).map((s) => {
            const on = malSource === s;
            return (
              <button
                key={s}
                type="button"
                  aria-pressed={on}
                disabled={busy}
                onClick={(): void => onPickSource(s)}
                style={css(
                  `min-height:44px;padding:8px 12px;font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;color:${
                    on ? "var(--accent)" : "var(--text-primary)"
                  };background:${
                    on ? "color-mix(in srgb,var(--accent) 10%,transparent)" : "var(--surface-card)"
                  };border:1px solid ${on ? "var(--accent)" : "var(--border-soft)"};border-radius:2px;cursor:pointer;`,
                )}
              >
                {MAL_SOURCE_LABEL[s]}
              </button>
            );
          })}
        </div>
      </div>
    ) : null;

  const kindLabel = spec.label;
  const title = `${module} · Upload target`;
  const sourceLabel = sourceRepo
    ? archiveSelected
      ? "Source archive"
      : icuhubSource
        ? `ICUHUB: ${selectedScmConnection?.display_name ?? "connection not selected"}`
        : "Direct Git URL"
    : module === "malware"
      ? MAL_SOURCE_LABEL[malSource]
      : spec.file
        ? "File upload"
        : "Descriptor only";
  const reviewDescriptor: Record<string, unknown> = {};
  for (const field of visibleDescriptorFields) {
    const value = descriptor[field.name] ?? "";
    reviewDescriptor[field.label] = field.name.toLowerCase().includes("password") ? (value ? "Set" : "Not set") : value || "—";
  }
  if (icuhubSource) {
    reviewDescriptor["SCM connection"] = selectedScmConnection?.display_name ?? "—";
    if (selectedScmConnection?.kind !== "generic_git") reviewDescriptor["Repository"] = icuhubRepository || "—";
    reviewDescriptor["Ref override"] = descriptor.ref ?? "—";
  }
  const reviewItems: WizardSummaryItem[] = [
    { label: "Target kind", value: kindLabel },
    { label: "Workspace", value: wsRows.find((workspace) => workspace.id === workspaceId)?.name ?? workspaceId },
    { label: "Display name", value: displayName },
    { label: "Source", value: sourceLabel },
    { label: "File", value: file ? `${file.name} · ${file.size.toLocaleString()} bytes` : wantsFile ? "No file selected" : "Not required" },
    { label: "Tags", value: tags.length > 0 ? tags.join(", ") : "None" },
  ];
  const summary: WizardSummaryItem[] = [];
  if (step >= 1) summary.push({ label: "Target kind", value: kindLabel });
  if (step >= 2) {
    summary.push({ label: "Display name", value: displayName });
    summary.push({ label: "Workspace", value: wsRows.find((workspace) => workspace.id === workspaceId)?.name ?? workspaceId });
    summary.push({ label: "Source", value: sourceLabel });
  }
  const createdBlock = created ? (
    <Panel title="Target created" status={<span style={css("font-size:14px;color:var(--status-ok);")}>Ingestion requested</span>}>
      <p style={css("margin:0 0 12px;font-size:14px;color:var(--text-muted);")}>The server returned these stored target and upload details.</p>
      <StructuredValue value={created} />
      {created.enqueue_error ? <p role="alert" style={css("font-size:14px;color:var(--status-warn);")}>The target was created, but ingestion was not queued: {created.enqueue_error}</p> : null}
    </Panel>
  ) : null;

  const statusStrip = (
    <>
      <span
        style={{
          display: "flex",
          alignItems: "center",
          padding: "0 11px",
          background: "var(--accent)",
          color: "var(--text-on-accent)",
          fontWeight: 700,
          letterSpacing: "0.14em",
        }}
      >
        {title}
      </span>
      <span
        style={{
          display: "flex",
          alignItems: "center",
          padding: "0 11px",
          textTransform: "none",
          letterSpacing: "0.03em",
          color: "var(--text-muted)",
        }}
      >
        {spec.mode === "vr-apk"
          ? "single-shot POST /vr/targets/upload-apk"
          : spec.mode === "vr-upload"
            ? "POST /vr/targets \u2192 POST /vr/targets/{id}/upload"
            : spec.mode === "vr-source"
              ? file
                ? "POST /vr/targets → POST /vr/targets/{id}/upload (source archive)"
                : icuhubSource
                  ? "POST /vr/targets (ICUHUB SCM descriptor)"
                  : "POST /vr/targets (direct Git descriptor)"
            : spec.mode === "vr-descriptor"
              ? "POST /vr/targets (descriptor only)"
              : spec.mode === "mal-source"
                ? icuhubSource
                  ? "POST /malware/targets (ICUHUB SCM descriptor)"
                  : "POST /malware/targets (direct Git descriptor)"
                : spec.mode === "mal-descriptor"
                  ? "POST /malware/targets (path descriptor)"
                  : "single-shot POST /malware/targets/upload"}
      </span>
      <span style={{ flex: 1 }} />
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
        current={step}
        issues={issues}
        summary={summary}
        onBack={created ? onBack : (): void => {
          setError(null);
          setPendingVrUploadId(null);
          setStep((currentStep) => Math.max(0, currentStep - 1));
        }}
        onNext={(): void => {
          setError(null);
          setStep((currentStep) => Math.min(2, currentStep + 1));
        }}
        onFinish={(): void => void onSubmit()}
        backLabel={created ? "Close" : "Back"}
        finishLabel={
          spec.mode === "vr-descriptor" ||
          spec.mode === "mal-descriptor" ||
          spec.mode === "mal-source" ||
          (spec.mode === "vr-source" && !file)
            ? "Create target"
            : "Upload target"
        }
        busy={busy}
        error={step === 2 ? error : null}
        onRetry={(): void => void onSubmit()}
        retryLabel={spec.mode === "vr-descriptor" || spec.mode === "mal-descriptor" || spec.mode === "mal-source" || (spec.mode === "vr-source" && !file) ? "Retry create target" : "Retry upload"}
        showPrimary={!created}
      >
        <main style={{ minWidth: 0 }}>
          {createdBlock ?? (step === 0 ? (
            <Panel title="Target kind" eyebrow={module}>
              <p style={css("margin:0 0 16px;font-size:var(--text-prose,16px);line-height:1.5;color:var(--text-muted);")}>The kind determines which source fields and ingestion endpoint this flow uses.</p>
              {kindGrid}
            </Panel>
          ) : step === 1 ? (
            <Panel title={kindLabel} eyebrow={`${module} target`}>
              <div style={css("display:flex;flex-direction:column;gap:16px;")}>
                {sourceBlock}
                {basicsBlock}
                {scmSourceBlock}
                {fileBlock}
                {icuhubSourceBlock}
                {descriptorBlock}
              </div>
            </Panel>
          ) : (
            <Panel title="Review target">
              <div style={css("display:flex;flex-direction:column;gap:16px;")}>
                <p style={css("margin:0;font-size:var(--text-prose,16px);line-height:1.5;color:var(--text-muted);")}>Check every value before starting the request. Use Back to change any field; your selected file and entries are preserved.</p>
                <WizardSummaryList title="Target review" items={reviewItems} />
                <section aria-label="Descriptor review">
                  <h4 style={css("font-size:14px;")}>Descriptor values</h4>
                  {Object.keys(reviewDescriptor).length > 0 ? <StructuredValue value={reviewDescriptor} /> : <span style={css("font-size:14px;color:var(--text-muted);")}>No additional descriptor values</span>}
                </section>
              </div>
            </Panel>
          ))}
        </main>
      </WizardShell>
    </ConsoleWindow>
  );
}
