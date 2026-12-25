/**
 * Per-resource FormSpec catalog for typed create/edit forms.
 *
 * Every entry is keyed the same way as PAGE_CONFIGS (`${moduleId}:${pageId}`)
 * so DataPage can look up the matching create/edit form directly. Field
 * names, types, and enum values are copied verbatim from the Pydantic
 * Create/Patch models -- deviate and the server 400s (ConfigDict extra=forbid).
 *
 * Sources:
 *   src/aila/modules/vr/contracts/{workspace,pattern,disclosure,fuzz}.py
 *   src/aila/modules/malware/contracts/{workspace,pattern,family,playbook,observation}.py
 *   src/aila/modules/forensics/contracts/project.py
 *   src/aila/api/schemas/{users,systems,automation,config,endpoints}.py
 *   src/aila/api/routers/{admin_teams,oidc,mcp_instances}.py
 */
import { OIDC_CALLBACK_PATH } from "../../api/auth";
import type { FieldSpec, FormSpec } from "./FieldForm";

// ---- enum option tables (copied from src/aila/**/enums) --------------------

const opt = (value: string, label?: string) => ({ value, label: label ?? value.replace(/_/g, " ") });

const VR_WORKSPACE_THEMES: { value: string; label: string }[] = [
  opt("browser_engines", "browser engines"),
  opt("linux_kernel", "linux kernel"),
  opt("container_runtimes", "container runtimes"),
  opt("industrial_scada", "industrial scada"),
  opt("mobile_baseband", "mobile baseband"),
  opt("custom"),
];
const MALWARE_WORKSPACE_THEMES: { value: string; label: string }[] = [
  opt("families"),
  opt("campaigns"),
  opt("incidents"),
  opt("custom"),
];
const WORKSPACE_STATUS: { value: string; label: string }[] = [opt("active"), opt("archived")];

const PATTERN_CONFIDENCE: { value: string; label: string }[] = [
  opt("exact"),
  opt("strong"),
  opt("medium"),
  opt("caveated"),
  opt("unknown"),
];
const PATTERN_SCOPE: { value: string; label: string }[] = [
  opt("local"),
  opt("workspace"),
  opt("team"),
  opt("global"),
];
const PATTERN_STATUS: { value: string; label: string }[] = [
  opt("draft"),
  opt("active"),
  opt("archived"),
];
const PATTERN_TRUST_TIER: { value: string; label: string }[] = [
  opt("verified"),
  opt("unreviewed"),
  opt("negative"),
];

const VR_PATTERN_KIND: { value: string; label: string }[] = [
  opt("exploitation_technique", "exploitation technique"),
  opt("fuzzing_strategy", "fuzzing strategy"),
  opt("search_heuristic", "search heuristic"),
  opt("tool_recipe", "tool recipe"),
  opt("triage_rule", "triage rule"),
];
const MALWARE_PATTERN_KIND: { value: string; label: string }[] = [
  opt("yara_template", "yara template"),
  opt("unpacker_recipe", "unpacker recipe"),
  opt("config_extractor_template", "config extractor template"),
  opt("family_fingerprint", "family fingerprint"),
  opt("config_extraction_heuristic", "config extraction heuristic"),
  opt("triage_rule", "triage rule"),
];

const ARTIFACT_TIER: { value: string; label: string }[] = [
  opt("working_poc", "working poc"),
  opt("sanitized_poc", "sanitized poc"),
  opt("no_poc", "no poc"),
];
const DISCLOSURE_STATUS: { value: string; label: string }[] = [
  opt("drafted"),
  opt("submitted"),
  opt("acknowledged"),
  opt("triaging"),
  opt("accepted"),
  opt("rejected"),
  opt("patched"),
  opt("published"),
  opt("closed"),
  opt("withdrawn"),
];

const CAMPAIGN_STATUS: { value: string; label: string }[] = [
  opt("created"),
  opt("running"),
  opt("paused"),
  opt("completed"),
  opt("failed"),
  opt("aborted"),
];

const FAMILY_STATUS: { value: string; label: string }[] = [
  opt("draft"),
  opt("active"),
  opt("archived"),
];
const PLAYBOOK_STATUS: { value: string; label: string }[] = [
  opt("draft"),
  opt("proposed"),
  opt("active"),
  opt("archived"),
];

const OBSERVATION_KIND: { value: string; label: string }[] = [
  opt("function_named", "function named"),
  opt("function_summarized", "function summarized"),
  opt("library_function", "library function"),
  opt("wrapper_function", "wrapper function"),
  opt("crypto_algorithm", "crypto algorithm"),
  opt("section_note", "section note"),
  opt("packer_detected", "packer detected"),
  opt("unpack_result", "unpack result"),
  opt("capability_detected", "capability detected"),
  opt("ttp_mapped", "ttp mapped"),
  opt("string_finding", "string finding"),
  opt("c2_url", "c2 url"),
  opt("c2_ip", "c2 ip"),
  opt("encryption_key", "encryption key"),
  opt("campaign_id", "campaign id"),
  opt("config_field", "config field"),
  opt("ioc_hash", "ioc hash"),
  opt("ioc_domain", "ioc domain"),
  opt("ioc_file_path", "ioc file path"),
  opt("ioc_registry_key", "ioc registry key"),
  opt("ioc_mutex", "ioc mutex"),
  opt("family_hint", "family hint"),
  opt("family_verdict", "family verdict"),
  opt("yara_rule_fragment", "yara rule fragment"),
];
const OBSERVATION_POLARITY: { value: string; label: string }[] = [
  opt("positive"),
  opt("negative"),
];
const OBSERVATION_SOURCE: { value: string; label: string }[] = [
  opt("agent"),
  opt("mcp_direct", "mcp direct"),
  opt("operator"),
  opt("playbook"),
];

// Illustrative key/value pairs only. MalwareObservationCreate declares payload
// as dict[str, Any], so these examples deliberately do not become validators or
// imply a required per-kind schema that the backend does not have.
const OBSERVATION_PAYLOAD_EXAMPLES: Record<string, string> = {
  function_named: "name = decrypt_config; address = 0x401000",
  function_summarized: "address = 0x401000; summary = Decodes the embedded configuration",
  library_function: "name = memcpy; library = msvcrt",
  wrapper_function: "name = send_wrapper; wraps = wininet.HttpSendRequest",
  crypto_algorithm: "algorithm = AES-256; evidence = detected constants at 0x402100",
  section_note: "section = .text; note = entry-point stubs precede the loader",
  packer_detected: "packer = UPX; evidence = section names and packer signature",
  unpack_result: "packer = UPX; output_path = C:\\samples\\unpacked.exe",
  capability_detected: "capability = process injection; evidence = matched capability rule",
  ttp_mapped: "technique_id = T1055; name = Process Injection",
  string_finding: "value = config.json; address = 0x403040",
  c2_url: "url = https://198.51.100.10/beacon; context = HTTP POST path",
  c2_ip: "ip = 198.51.100.10; port = 443",
  encryption_key: "algorithm = AES; key = 0011223344556677",
  campaign_id: "campaign_id = campaign-2026-04",
  config_field: "name = sleep_interval; value = 5000",
  ioc_hash: "algorithm = sha256; value = aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  ioc_domain: "domain = example.test",
  ioc_file_path: "path = C:\\Windows\\Temp\\loader.dll",
  ioc_registry_key: "path = HKCU\\Software\\Example\\Run; value = loader",
  ioc_mutex: "name = Local\\ExampleMutex",
  family_hint: "family = ExampleLoader; rationale = shared string and import pattern",
  family_verdict: "family = ExampleLoader; rationale = confirmed configuration layout",
  yara_rule_fragment: "rule_fragment = $config_marker = \"example marker\"",
};

const USER_ROLES: { value: string; label: string }[] = [
  opt("admin"),
  opt("operator"),
  opt("reader"),
];
const OIDC_PROVIDER_TYPES: { value: string; label: string }[] = [
  opt("microsoft"),
  opt("google"),
  opt("generic"),
];

// ---- shared field constructors --------------------------------------------

const workspaceRef = (endpoint: string, required = true): FieldSpec => ({
  name: "workspace_id",
  label: "workspace",
  type: "select",
  required,
  optionsFrom: endpoint,
  optionsValueField: "id",
  optionsLabelField: "name",
});

// ============================================================================
// CREATE FORMS
// ============================================================================

export const CREATE_FORMS = {
  // -- VR ---------------------------------------------------------------
  "vr:workspaces": {
    title: "vr \u00b7 new workspace",
    endpoint: "/vr/workspaces",
    method: "POST",
    fields: [
      { name: "name", label: "name", type: "text", required: true, placeholder: "Browser engines" },
      {
        name: "slug",
        label: "slug (url-safe)",
        type: "text",
        required: true,
        placeholder: "browser-engines",
        help: "lowercase alphanumeric + hyphen/underscore",
      },
      { name: "description", label: "description", type: "textarea" },
      { name: "theme", label: "theme", type: "select", options: VR_WORKSPACE_THEMES, help: "Research focus used to organize the workspace. Theme does not change analysis behavior or verdict polarity; Custom fits mixed research." },
    ],
  },
  "vr:patterns": {
    title: "vr \u00b7 new pattern",
    endpoint: "/vr/patterns",
    method: "POST",
    fields: [
      workspaceRef("/vr/workspaces"),
      {
        name: "investigation_id",
        label: "source investigation (optional)",
        type: "text",
        help: "investigation id if extracted from an investigation",
      },
      { name: "kind", label: "kind", type: "select", required: true, options: VR_PATTERN_KIND },
      { name: "summary", label: "one-line summary", type: "text", required: true },
      { name: "body", label: "body", type: "textarea", required: true },
      { name: "applicability", label: "applicability (target_kinds/languages/bug_classes as lists)", type: "keyval" },
      { name: "confidence", label: "confidence", type: "select", options: PATTERN_CONFIDENCE },
      { name: "evidence_refs", label: "evidence refs", type: "tags" },
      { name: "scope", label: "scope", type: "select", options: PATTERN_SCOPE },
      // trust_tier is stamped at write time (RFC-08) and the store overrides
      // any payload value, so an operator control here would be dead. The
      // detail view surfaces trust_tier read-only instead.
    ],
  },

  // -- Malware ----------------------------------------------------------
  "malware:workspaces": {
    title: "malware \u00b7 new workspace",
    endpoint: "/malware/workspaces",
    method: "POST",
    fields: [
      { name: "name", label: "name", type: "text", required: true },
      {
        name: "slug",
        label: "slug (url-safe)",
        type: "text",
        required: true,
        help: "lowercase alphanumeric + hyphen/underscore",
      },
      { name: "description", label: "description", type: "textarea" },
      { name: "theme", label: "theme", type: "select", options: MALWARE_WORKSPACE_THEMES },
    ],
  },
  // MalwareProjectCreate (malware/contracts/project.py): binds one existing
  // target to an analysis workstation inside a workspace.
  "malware:projects": {
    title: "malware \u00b7 new project",
    endpoint: "/malware/projects",
    method: "POST",
    fields: [
      { name: "name", label: "project name", type: "text", required: true },
      workspaceRef("/malware/workspaces"),
      {
        name: "target_id",
        label: "target",
        type: "select",
        required: true,
        optionsFrom: "/malware/targets",
        optionsValueField: "id",
        optionsLabelField: "display_name",
      },
      {
        name: "analysis_system_id",
        label: "analysis workstation",
        type: "select",
        required: true,
        optionsFrom: "/systems",
        optionsValueField: "id",
        optionsLabelField: "name",
      },
      { name: "context_notes", label: "context notes", type: "textarea" },
    ],
  },
  "malware:patterns": {
    title: "malware \u00b7 new pattern",
    endpoint: "/malware/patterns",
    method: "POST",
    fields: [
      workspaceRef("/malware/workspaces"),
      { name: "investigation_id", label: "source investigation (optional)", type: "text" },
      { name: "kind", label: "kind", type: "select", required: true, options: MALWARE_PATTERN_KIND },
      { name: "summary", label: "one-line summary", type: "text", required: true },
      { name: "body", label: "body", type: "textarea", required: true },
      { name: "applicability", label: "applicability (target_kinds/families/capabilities as lists)", type: "keyval" },
      { name: "confidence", label: "confidence", type: "select", options: PATTERN_CONFIDENCE },
      { name: "evidence_refs", label: "evidence refs", type: "tags" },
      { name: "scope", label: "scope", type: "select", options: PATTERN_SCOPE },
      { name: "trust_tier", label: "trust tier", type: "select", options: PATTERN_TRUST_TIER },
    ],
  },
  "malware:families": {
    title: "malware \u00b7 new family",
    endpoint: "/malware/families",
    method: "POST",
    fields: [
      workspaceRef("/malware/workspaces"),
      { name: "name", label: "family name", type: "text", required: true },
      { name: "aliases", label: "aliases", type: "tags" },
      { name: "description", label: "description", type: "textarea" },
      { name: "actor_cluster", label: "actor cluster", type: "text" },
      { name: "references", label: "references", type: "tags" },
      { name: "status", label: "status", type: "select", options: FAMILY_STATUS },
    ],
  },
  "malware:playbooks": {
    title: "malware \u00b7 new playbook",
    endpoint: "/malware/playbooks",
    method: "POST",
    fields: [
      workspaceRef("/malware/workspaces"),
      { name: "name", label: "name", type: "text", required: true },
      { name: "description", label: "description", type: "textarea" },
      { name: "steps", label: "steps", type: "steps", required: true, help: "at least one step" },
      { name: "status", label: "status", type: "select", options: PLAYBOOK_STATUS },
      {
        name: "family_ids",
        label: "attached families (ids)",
        type: "tags",
        help: "family ids from the families catalog",
      },
    ],
  },
  "malware:observations": {
    title: "malware \u00b7 new observation",
    endpoint: "/malware/observations",
    method: "POST",
    fields: [
      {
        name: "target_id",
        label: "target",
        type: "select",
        required: true,
        optionsFrom: "/malware/targets",
        optionsValueField: "id",
        optionsLabelField: "display_name",
      },
      { name: "kind", label: "kind", type: "select", required: true, options: OBSERVATION_KIND },
      { name: "polarity", label: "polarity", type: "select", options: OBSERVATION_POLARITY },
      {
        name: "source",
        label: "source",
        type: "select",
        options: OBSERVATION_SOURCE,
        help: "operator-created rows should choose 'operator'",
      },
      {
        name: "payload",
        label: "payload (kind-specific)",
        type: "keyval",
        help: (values) => {
          const kind = typeof values.kind === "string" ? values.kind : "";
          const example = OBSERVATION_PAYLOAD_EXAMPLES[kind];
          return example
            ? `Example entries for ${kind.replaceAll("_", " ")} (illustration only, not a required schema): ${example}`
            : "Choose a kind to see an example. Payload remains a free-form object; the backend declares no per-kind required schema.";
        },
      },
      { name: "evidence_refs", label: "evidence refs", type: "tags" },
      { name: "supersedes_id", label: "supersedes (id)", type: "text" },
    ],
  },

  // -- Admin ------------------------------------------------------------
  "admin:users": {
    title: "admin \u00b7 new user",
    endpoint: "/users",
    method: "POST",
    description: "Create a local account. The person signs in with this username, not their email address.",
    fields: [
      { name: "username", label: "username", type: "text", required: true, placeholder: "3-64 characters", autoComplete: "off", help: "Unique sign-in name, 3–64 characters." },
      { name: "password", label: "temporary password", type: "password", required: true, autoComplete: "new-password", help: "At least 8 characters. NIST 800-63B does not require composition rules; share the password securely." },
      { name: "email", label: "contact email (optional)", type: "email", autoComplete: "email", help: "Used as the account's contact address. Sign-in still uses the username." },
      { name: "role", label: "console role", type: "select", options: USER_ROLES, help: "Admin manages users and settings. Operator performs work. Reader has read-only access." },
      { name: "group_id", label: "access-control group ID (optional)", type: "text", help: "Groups define access control and are separate from team data isolation." },
      {
        name: "team_id",
        label: "home team",
        type: "select",
        optionsFrom: "/admin/teams",
        optionsValueField: "id",
        optionsLabelField: "name",
        help: "Select the data-isolation boundary for this user's records and work.",
      },
    ],
  },
  "admin:teams": {
    title: "admin \u00b7 new team",
    endpoint: "/admin/teams",
    method: "POST",
    fields: [
      { name: "name", label: "team name", type: "text", required: true },
      { name: "description", label: "description", type: "textarea" },
    ],
  },
  "admin:oidc-providers": {
    title: "admin \u00b7 new OIDC provider",
    endpoint: "/auth/oidc/providers",
    method: "POST",
    description: () => `Register this exact callback URL with the identity provider: ${window.location.origin}${OIDC_CALLBACK_PATH}`,
    fields: [
      { name: "provider_name", label: "internal provider name", type: "text", required: true, placeholder: "1-64 characters", help: "A unique administrator-facing identifier for this configuration." },
      { name: "provider_type", label: "provider type", type: "select", required: true, options: OIDC_PROVIDER_TYPES, help: "Choose the identity provider before entering its connection details." },
      { name: "display_name", label: "sign-in button label (optional)", type: "text", help: "Shown to users on the login page. Defaults to the internal provider name." },
      { name: "tenant_id", label: "Microsoft Entra tenant ID", type: "text", required: true, visibleWhen: { field: "provider_type", equals: "microsoft" }, help: "The Entra directory tenant ID or a supported tenant segment such as common." },
      { name: "issuer_url", label: "OIDC issuer URL", type: "text", required: true, visibleWhen: { field: "provider_type", equals: "generic" }, placeholder: "https://identity.example.com", help: "The issuer base URL. AILA reads its standard .well-known/openid-configuration document during sign-in." },
      { name: "client_id", label: "OIDC client ID", type: "text", required: true, help: "The public application identifier registered with this identity provider." },
      { name: "client_secret", label: "OIDC client secret", type: "password", required: true, autoComplete: "new-password", help: "Stored encrypted and never returned by the server." },
      { name: "scopes", label: "OIDC scopes", type: "tags", help: "Defaults to openid, email, and profile when left empty." },
      { name: "is_enabled", label: "show this provider on the login page", type: "checkbox" },
      {
        name: "default_team_id",
        label: "default home team",
        type: "select",
        optionsFrom: "/admin/teams",
        optionsValueField: "id",
        optionsLabelField: "name",
        help: "New SSO users join this data-isolation team. Configure it before allowing users without an existing team to sign in.",
      },
    ],
  },
  // NOTE: `admin:automation` CREATE lives in the bespoke AutomationWizard
  // (registered as `admin:new-automation`), not as a FieldForm spec. The
  // wizard drives the same POST /automation/schedules with a stepped UX
  // over the live action catalog + system fleet + cron preset picker.
  // NOTE: `admin:scheduled-reports` CREATE lives in the bespoke
  // ScheduledReportWizard (registered as `admin:new-scheduled-report`), not
  // as a FieldForm spec. The wizard drives the same POST /scheduled-reports
  // over the live kinds catalog + typed options + email recipient chips +
  // cron preset picker.
  "admin:mcp-instances": {
    title: "admin \u00b7 new mcp instance",
    endpoint: "/platform/mcp/instances",
    method: "POST",
    description: "HTTP connects to a remote MCP server URL. Stdio launches a local server command and communicates over standard input/output.",
    fields: [
      { name: "name", label: "instance name", type: "text", required: true },
      { name: "transport", label: "transport", type: "select", required: true, defaultValue: "http", options: [opt("http"), opt("stdio")] },
      { name: "endpoint", label: "HTTP endpoint", type: "text", required: true, visibleWhen: { field: "transport", equals: "http" }, placeholder: "https://mcp.example.com", help: "Absolute URL of the remote MCP server." },
      { name: "endpoint", label: "Stdio command", type: "text", required: true, visibleWhen: { field: "transport", equals: "stdio" }, placeholder: "python -m example_mcp.server", help: "Command AILA launches as the local MCP server; this is not a URL." },
      { name: "capability_tags", label: "capability tags", type: "tags" },
      { name: "enabled", label: "enabled", type: "checkbox" },
      { name: "module_scope", label: "module scope", type: "text" },
      {
        name: "team_id",
        label: "team",
        type: "select",
        optionsFrom: "/admin/teams",
        optionsValueField: "id",
        optionsLabelField: "name",
      },
      { name: "instance_id", label: "explicit instance id", type: "text" },
    ],
  },
  "admin:specialist-agents": {
    title: "admin \u00b7 register agent",
    endpoint: "/agents/specialists",
    method: "POST",
    fields: [
      { name: "name", label: "agent name", type: "text", required: true, placeholder: "e.g. custom_hunter" },
      {
        name: "module_id",
        label: "module",
        type: "select",
        required: true,
        options: [
          opt("vr"),
          opt("platform"),
          opt("malware"),
          opt("forensics"),
        ],
      },
      {
        name: "agent_type",
        label: "agent classification",
        type: "select",
        required: true,
        options: [
          opt("core", "core (dialectic spine persona)"),
          opt("specialist", "specialist (on-demand expert)"),
          opt("system", "system (arbitrator / verifier)"),
        ],
      },
      { name: "capability", label: "capability", type: "text", required: true, placeholder: "e.g. binary-audit, exploit-dev" },
      { name: "model_role", label: "model role override", type: "text", placeholder: "researcher, critic, implementer, reasoning, fast" },
      { name: "prompt_key", label: "prompt store key", type: "text", placeholder: "e.g. vr/vulnerability_research.discovery_research/halvar" },
      { name: "rag_scope", label: "rag retrieval scope", type: "text", placeholder: "comma-delimited: cve_intel,patterns,knowledge,corpus" },
      { name: "strategy_family", label: "strategy family", type: "text" },
      { name: "description", label: "description & instructions", type: "textarea" },
      { name: "enabled", label: "enabled", type: "checkbox" },
    ],
  },
  "admin:prompts": {
    title: "admin \u00b7 register prompt version",
    endpoint: "/admin/prompts/versions",
    method: "POST",
    fields: [
      { name: "key", label: "prompt key", type: "text", required: true, placeholder: "e.g. vr/vulnerability_research.discovery_research/custom_agent" },
      { name: "author", label: "author", type: "text", placeholder: "e.g. operator" },
      { name: "notes", label: "change notes", type: "text", placeholder: "e.g. updated verification criteria" },
      { name: "body", label: "prompt body", type: "textarea", required: true },
    ],
  },
  "admin:eval-calibrators": {
    title: "admin \u00b7 train calibrator",
    endpoint: "/admin/eval/calibrators/train",
    method: "POST",
    fields: [
      { name: "task_type", label: "task type", type: "text", required: true, placeholder: "e.g. vr.finding_accept", help: "fits isotonic + temperature calibrators from this task_type's accept/reject history; persists a candidate (inert until promoted)" },
    ],
  },
} satisfies Record<string, FormSpec>;

// ============================================================================
// EDIT FORMS  (PATCH / PUT -- omit untouched fields to preserve server state)
// ============================================================================

export const EDIT_FORMS = {
  // -- VR ---------------------------------------------------------------
  "vr:workspaces": {
    title: "vr \u00b7 edit workspace",
    endpoint: "/vr/workspaces/{id}",
    method: "PATCH",
    fields: [
      { name: "name", label: "name", type: "text" },
      { name: "description", label: "description", type: "textarea" },
      { name: "theme", label: "theme", type: "select", options: VR_WORKSPACE_THEMES, help: "Research focus used to organize the workspace. Theme does not change analysis behavior or verdict polarity; Custom fits mixed research." },
      { name: "status", label: "status", type: "select", options: WORKSPACE_STATUS },
    ],
  },
  "vr:patterns": {
    title: "vr \u00b7 edit pattern",
    endpoint: "/vr/patterns/{id}",
    method: "PATCH",
    fields: [
      { name: "summary", label: "summary", type: "text" },
      { name: "body", label: "body", type: "textarea" },
      { name: "applicability", label: "applicability", type: "keyval" },
      { name: "confidence", label: "confidence", type: "select", options: PATTERN_CONFIDENCE },
      { name: "status", label: "status", type: "select", options: PATTERN_STATUS },
      { name: "scope", label: "scope", type: "select", options: PATTERN_SCOPE, help: "scope demotion rejected by server" },
      { name: "superseded_by", label: "superseded by (id)", type: "text" },
    ],
  },
  "vr:disclosures": {
    title: "vr \u00b7 edit disclosure",
    endpoint: "/vr/disclosures/{id}",
    method: "PATCH",
    fields: [
      { name: "status", label: "status", type: "select", options: DISCLOSURE_STATUS },
      { name: "poc_tier", label: "poc tier", type: "select", options: ARTIFACT_TIER },
      { name: "severity_rating", label: "severity", type: "text" },
      { name: "embargo_days_override", label: "embargo (days)", type: "number", min: 0, max: 730 },
      { name: "vendor_reference", label: "vendor reference", type: "text" },
      { name: "bounty_awarded_usd", label: "bounty awarded (usd)", type: "number", min: 0 },
      { name: "notes", label: "notes", type: "textarea" },
    ],
  },
  "vr:fuzz-campaigns": {
    title: "vr \u00b7 edit fuzz campaign",
    endpoint: "/vr/fuzz/campaigns/{id}",
    method: "PATCH",
    fields: [
      { name: "status", label: "status", type: "select", options: CAMPAIGN_STATUS },
      { name: "notes", label: "notes", type: "textarea" },
      { name: "duration_hours", label: "duration (hours)", type: "number", min: 1, max: 720 },
    ],
  },

  // -- Malware ----------------------------------------------------------
  "malware:workspaces": {
    title: "malware \u00b7 edit workspace",
    endpoint: "/malware/workspaces/{id}",
    method: "PATCH",
    fields: [
      { name: "name", label: "name", type: "text" },
      { name: "description", label: "description", type: "textarea" },
      { name: "theme", label: "theme", type: "select", options: MALWARE_WORKSPACE_THEMES },
      { name: "status", label: "status", type: "select", options: WORKSPACE_STATUS },
    ],
  },
  "malware:patterns": {
    title: "malware \u00b7 edit pattern",
    endpoint: "/malware/patterns/{id}",
    method: "PATCH",
    fields: [
      { name: "summary", label: "summary", type: "text" },
      { name: "body", label: "body", type: "textarea" },
      { name: "applicability", label: "applicability", type: "keyval" },
      { name: "confidence", label: "confidence", type: "select", options: PATTERN_CONFIDENCE },
      { name: "status", label: "status", type: "select", options: PATTERN_STATUS },
      { name: "scope", label: "scope", type: "select", options: PATTERN_SCOPE },
      { name: "superseded_by", label: "superseded by (id)", type: "text" },
    ],
  },
  "malware:families": {
    title: "malware \u00b7 edit family",
    endpoint: "/malware/families/{id}",
    method: "PATCH",
    fields: [
      { name: "name", label: "family name", type: "text" },
      { name: "aliases", label: "aliases", type: "tags" },
      { name: "description", label: "description", type: "textarea" },
      { name: "actor_cluster", label: "actor cluster", type: "text" },
      { name: "references", label: "references", type: "tags" },
      { name: "status", label: "status", type: "select", options: FAMILY_STATUS },
    ],
  },
  "malware:playbooks": {
    title: "malware \u00b7 edit playbook",
    endpoint: "/malware/playbooks/{id}",
    method: "PATCH",
    fields: [
      { name: "name", label: "name", type: "text" },
      { name: "description", label: "description", type: "textarea" },
      { name: "steps", label: "steps", type: "steps" },
      { name: "status", label: "status", type: "select", options: PLAYBOOK_STATUS },
      { name: "family_ids", label: "attached families (ids)", type: "tags" },
    ],
  },

  // -- Admin ------------------------------------------------------------
  "admin:users": {
    title: "admin \u00b7 edit user",
    endpoint: "/users/{id}",
    method: "PATCH",
    fields: [
      { name: "email", label: "contact email (optional)", type: "email", autoComplete: "email", help: "Changes the contact address only; the sign-in username is unchanged." },
      { name: "role", label: "console role", type: "select", options: USER_ROLES, help: "Admin manages users and settings. Operator performs work. Reader has read-only access." },
      { name: "group_id", label: "access-control group ID (optional)", type: "text", help: "Groups define access control and are separate from team data isolation." },
      {
        name: "team_id",
        label: "home team",
        type: "select",
        optionsFrom: "/admin/teams",
        optionsValueField: "id",
        optionsLabelField: "name",
        help: "Changes the data-isolation boundary for this user's records and work.",
      },
      { name: "is_active", label: "active (clear to deactivate without deleting history)", type: "checkbox" },
    ],
  },
  "admin:teams": {
    title: "admin \u00b7 edit team",
    endpoint: "/admin/teams/{id}",
    method: "PUT",
    fields: [
      { name: "name", label: "team name", type: "text" },
      { name: "description", label: "description", type: "textarea" },
    ],
  },
  "admin:oidc-providers": {
    title: "admin \u00b7 edit OIDC provider",
    endpoint: "/auth/oidc/providers/{id}",
    method: "PUT",
    description: () => `The identity provider must use this exact callback URL: ${window.location.origin}${OIDC_CALLBACK_PATH}`,
    fields: [
      { name: "provider_name", label: "internal provider name", type: "text", help: "A unique administrator-facing identifier for this configuration." },
      { name: "provider_type", label: "provider type", type: "select", options: OIDC_PROVIDER_TYPES, help: "Changing the type also changes which connection fields are required." },
      { name: "display_name", label: "sign-in button label (optional)", type: "text", help: "Shown to users on the login page. Defaults to the internal provider name." },
      { name: "tenant_id", label: "Microsoft Entra tenant ID", type: "text", required: true, visibleWhen: { field: "provider_type", equals: "microsoft" }, help: "The Entra directory tenant ID or a supported tenant segment such as common." },
      { name: "issuer_url", label: "OIDC issuer URL", type: "text", required: true, visibleWhen: { field: "provider_type", equals: "generic" }, placeholder: "https://identity.example.com", help: "The issuer base URL used for standard OIDC discovery during sign-in." },
      { name: "client_id", label: "OIDC client ID", type: "text" },
      { name: "client_secret", label: "replacement OIDC client secret", type: "password", autoComplete: "new-password", help: "Leave blank to keep the current encrypted secret." },
      { name: "scopes", label: "OIDC scopes", type: "tags", help: "Defaults to openid, email, and profile when left empty." },
      { name: "is_enabled", label: "show this provider on the login page", type: "checkbox" },
      {
        name: "default_team_id",
        label: "default home team",
        type: "select",
        optionsFrom: "/admin/teams",
        optionsValueField: "id",
        optionsLabelField: "name",
        help: "New SSO users join this data-isolation team. Required for users without an existing team.",
      },
    ],
  },
  "admin:automation": {
    title: "admin \u00b7 edit automation schedule",
    endpoint: "/automation/schedules/{id}",
    method: "PATCH",
    fields: [
      { name: "cron_expression", label: "cron expression", type: "text" },
      { name: "action_kwargs", label: "action arguments", type: "keyval" },
      { name: "enabled", label: "enabled", type: "checkbox" },
    ],
  },
  "admin:scheduled-reports": {
    title: "admin \u00b7 edit scheduled report",
    endpoint: "/scheduled-reports/{id}",
    method: "PATCH",
    fields: [
      { name: "name", label: "report name", type: "text" },
      { name: "cron_expression", label: "cron expression", type: "text" },
      { name: "recipient_emails_json", label: "recipients", type: "json-array-tags" },
      { name: "config_json", label: "report options", type: "json-object-keyval" },
      { name: "is_active", label: "active", type: "checkbox" },
    ],
  },
  "admin:mcp-instances": {
    title: "admin \u00b7 edit mcp instance",
    endpoint: "/platform/mcp/instances/{id}",
    method: "PATCH",
    fields: [
      { name: "endpoint", label: "HTTP endpoint or stdio command", type: "text", help: "Use a remote server URL for HTTP transport or the local launch command for stdio transport." },
      { name: "enabled", label: "enabled", type: "checkbox" },
      { name: "capability_tags", label: "capability tags", type: "tags" },
      {
        name: "team_id",
        label: "team",
        type: "select",
        optionsFrom: "/admin/teams",
        optionsValueField: "id",
        optionsLabelField: "name",
      },
    ],
  },
  // Config is edit-only: namespace + key are the composite path key. FieldForm
  // substitutes both {namespace} and {key} directly from the selected row.
  // The value widget derives from the row's value_type (text/number/checkbox)
  // via typeFrom; the backend casts by the schema type, so there is no
  // free-form type select. The row detail already surfaces the effective
  // value + env override; this form edits the stored DB value.
  "admin:config": {
    title: "admin \u00b7 edit config value",
    endpoint: "/config/{namespace}/{key}",
    method: "PUT",
    fields: [
      {
        name: "value",
        label: "value",
        type: "text",
        typeFrom: "value_type",
        required: true,
        help: "stored value; an env override (AILA_*) wins at runtime when set",
      },
    ],
  },
  "admin:specialist-agents": {
    title: "admin \u00b7 edit agent",
    endpoint: "/agents/specialists",
    method: "POST",
    fields: [
      { name: "name", label: "agent name", type: "text", required: true },
      {
        name: "module_id",
        label: "module",
        type: "select",
        required: true,
        options: [
          opt("vr"),
          opt("platform"),
          opt("malware"),
          opt("forensics"),
        ],
      },
      {
        name: "agent_type",
        label: "agent classification",
        type: "select",
        required: true,
        options: [
          opt("core", "core (dialectic spine persona)"),
          opt("specialist", "specialist (on-demand expert)"),
          opt("system", "system (arbitrator / verifier)"),
        ],
      },
      { name: "capability", label: "capability", type: "text", required: true },
      { name: "model_role", label: "model role override", type: "text" },
      { name: "prompt_key", label: "prompt store key", type: "text" },
      { name: "rag_scope", label: "rag retrieval scope", type: "text" },
      { name: "strategy_family", label: "strategy family", type: "text" },
      { name: "description", label: "description & instructions", type: "textarea" },
      { name: "enabled", label: "enabled", type: "checkbox" },
    ],
  },
  "admin:prompts": {
    title: "admin \u00b7 register prompt version",
    endpoint: "/admin/prompts/versions",
    method: "POST",
    fields: [
      { name: "key", label: "prompt key", type: "text", required: true },
      { name: "author", label: "author", type: "text" },
      { name: "notes", label: "change notes", type: "text" },
      { name: "body", label: "prompt body", type: "textarea", required: true },
    ],
  },
} satisfies Record<string, FormSpec>;
