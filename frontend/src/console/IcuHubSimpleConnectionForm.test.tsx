// @vitest-environment jsdom

import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { ConnectorManifest, JsonSchema } from "../api/icuhub";
import IcuHubSimpleConnectionForm, {
  buildSimpleConnectionPayload,
  createSimpleConnectionDraft,
  simpleSecretFields,
  simpleSecretLabel,
  validateSimpleConnection,
} from "./IcuHubSimpleConnectionForm";
import type { SimpleConnectionDraft } from "./IcuHubSimpleConnectionForm";

const SECRET_REF: JsonSchema = {
  type: "object",
  title: "SecretRef",
  properties: { ref: { type: "string", writeOnly: true } },
  required: ["ref"],
  writeOnly: true,
};

function secretRef(nullable = false): JsonSchema {
  return nullable
    ? { anyOf: [{ $ref: "#/$defs/SecretRef" }, { type: "null" }], default: null, writeOnly: true }
    : { $ref: "#/$defs/SecretRef", writeOnly: true };
}

function manifest(kind: string, configSchema: JsonSchema, displayName: string | null = null): ConnectorManifest {
  return {
    formatVersion: 1,
    kind,
    version: "1.0.0",
    displayName,
    description: null,
    configSchema,
    auth: [],
    scopes: [],
    operations: [],
    actions: [],
    enrollment: null,
  };
}

function schemaManifest(
  kind: string,
  properties: Record<string, JsonSchema>,
  required: string[] = [],
): ConnectorManifest {
  return manifest(kind, {
    type: "object",
    $defs: { SecretRef: SECRET_REF },
    properties,
    required,
  });
}

function jiraDataCenterManifest(): ConnectorManifest {
  return manifest("jira_dc", {
    type: "object",
    title: "JiraDataCenterConfig",
    additionalProperties: false,
    $defs: {
      SecretRef: SECRET_REF,
      AuditFileSource: {
        type: "object",
        additionalProperties: false,
        properties: {
          node: { type: "string", minLength: 1, maxLength: 255 },
          path: { type: "string", minLength: 1, maxLength: 1024 },
          url: { type: "string", minLength: 1, maxLength: 2048 },
        },
        required: ["node", "path", "url"],
      },
    },
    properties: {
      allow_plain_http_loopback: { type: "boolean", title: "Allow Plain Http Loopback", default: false },
      attachment_max_bytes: { type: "integer", default: 16777216, minimum: 1, maximum: 67108864 },
      audit_collector_ca_bundle: secretRef(true),
      audit_collector_client_cert: secretRef(true),
      audit_collector_client_key: secretRef(true),
      audit_collector_token: secretRef(true),
      audit_files: { type: "array", default: [], items: { $ref: "#/$defs/AuditFileSource" } },
      audit_max_bytes: { type: "integer", default: 67108864, minimum: 1, maximum: 268435456 },
      base_url: { type: "string", title: "Base Url" },
      ca_bundle_pem: { anyOf: [{ type: "string" }, { type: "null" }], default: null },
      client_cert: secretRef(true),
      client_key: secretRef(true),
      destructive_enabled: { type: "boolean", default: false },
      jql: { type: "string", default: "ORDER BY updated ASC, id ASC" },
      max_pages: { type: "integer", default: 10000, minimum: 1, maximum: 100000 },
      max_tie_ids: { type: "integer", default: 10000, minimum: 100, maximum: 1000000 },
      page_size: { type: "integer", default: 100, minimum: 1, maximum: 1000 },
      personal_access_token: { $ref: "#/$defs/SecretRef", writeOnly: true },
      proxy_url: { anyOf: [{ type: "string" }, { type: "null" }], default: null },
      timeout_s: { type: "number", default: 30, exclusiveMinimum: 0 },
      webhook_registration_family: { type: "string", default: "auto", enum: ["auto", "pre_10", "jira_10"] },
    },
    required: ["base_url", "personal_access_token"],
  }, "Jira Data Center");
}

function Harness({ connector, initial, onDraftChange }: {
  connector: ConnectorManifest;
  initial?: SimpleConnectionDraft;
  onDraftChange?: (value: SimpleConnectionDraft) => void;
}) {
  const [value, setValue] = useState(() => initial ?? createSimpleConnectionDraft(connector));
  const update = (next: SimpleConnectionDraft) => {
    setValue(next);
    onDraftChange?.(next);
  };
  return <IcuHubSimpleConnectionForm manifest={connector} value={value} onChange={update} />;
}

afterEach(cleanup);

describe("ICUHUB simple connection setup", () => {
  it("shows Jira DC loopback opt-in unchecked and submits its checked value with the PAT", () => {
    const connector = jiraDataCenterManifest();
    const initial = createSimpleConnectionDraft(connector);
    expect(initial.config).toMatchObject({ base_url: "", allow_plain_http_loopback: false, timeout_s: 30 });
    expect(initial.secrets).toEqual({ personal_access_token: "" });

    let latest: SimpleConnectionDraft = initial;
    render(<Harness connector={connector} onDraftChange={(value) => { latest = value; }} />);
    const loopback = screen.getByRole("checkbox", { name: "Allow plain HTTP on loopback" });
    expect(loopback.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(
      "Loopback only: permits unencrypted HTTP to a local instance; credentials are sent without encryption.",
    )).toBeTruthy();
    expect(screen.queryByLabelText("Timeout S")).toBeNull();
    expect(screen.queryByLabelText("Jql")).toBeNull();
    expect(screen.queryByLabelText("Webhook Registration Family")).toBeNull();

    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "http://127.0.0.1:8080" } });
    fireEvent.change(screen.getByLabelText("Personal access token"), { target: { value: "jira-dc-pat" } });
    fireEvent.click(loopback);

    expect(loopback.getAttribute("aria-checked")).toBe("true");
    const payload = buildSimpleConnectionPayload(connector, latest);
    expect(payload.config).toMatchObject({
      base_url: "http://127.0.0.1:8080",
      allow_plain_http_loopback: true,
      timeout_s: 30,
      jql: "ORDER BY updated ASC, id ASC",
    });
    expect(payload.secrets).toEqual({ personal_access_token: "jira-dc-pat" });
  });

  it("reveals non-Jira loopback settings only after a loopback URL is entered", () => {
    const connector = schemaManifest("smtp", {
      allow_plain_http_loopback: { type: "boolean", default: false },
      base_url: { type: "string", default: "" },
    });
    let latest = createSimpleConnectionDraft(connector);
    render(<Harness connector={connector} onDraftChange={(value) => { latest = value; }} />);
    expect(screen.queryByRole("checkbox", { name: "Allow plain HTTP on loopback" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Local / advanced connection settings" })).toBeNull();

    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "http://127.0.0.1:8080" } });
    expect(screen.getByRole("group", { name: "Local / advanced connection settings" }).textContent).toContain("Local / advanced");
    const loopback = screen.getByRole("checkbox", { name: "Allow plain HTTP on loopback" });
    fireEvent.click(loopback);
    expect(loopback.getAttribute("aria-checked")).toBe("true");
    expect(buildSimpleConnectionPayload(connector, latest).config).toMatchObject({
      base_url: "http://127.0.0.1:8080",
      allow_plain_http_loopback: true,
    });

    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://smtp.example.test" } });
    expect(screen.queryByRole("checkbox", { name: "Allow plain HTTP on loopback" })).toBeNull();
  });

  it("supports Fortify FoD client credentials and hidden operation safety defaults", () => {
    const connector: ConnectorManifest = {
      ...manifest("fortify_fod", {
        type: "object",
        $defs: { SecretRef: SECRET_REF },
        properties: {
          base_url: { type: "string", format: "uri" },
          client_id: { type: "string" },
          client_secret: { $ref: "#/$defs/SecretRef", writeOnly: true },
          client_key: secretRef(true),
          client_cert: secretRef(true),
          verify_tls: { type: "boolean", default: true },
          write_enabled: { type: "boolean", default: false },
          destructive_enabled: { type: "boolean", default: true },
          ignored_optional: { type: "string" },
        },
        required: ["base_url", "client_id", "client_secret", "write_enabled", "destructive_enabled"],
      }, "Fortify FoD"),
      enrollment: {
        oauth: { supported: false, scopes: [] },
        secretFields: ["client_secret", "client_key", "client_cert"],
      },
      operations: [
        { name: "read_items", classification: "read", inputSchema: { type: "object" } },
        { name: "write_items", classification: "write", inputSchema: { type: "object" } },
        { name: "delete_items", classification: "destructive", inputSchema: { type: "object" } },
      ],
      actions: [
        { name: "export_report", classification: "write", inputSchema: { type: "object" } },
        { name: "purge_project", classification: "destructive", inputSchema: { type: "object" } },
      ],
    };
    const draft = createSimpleConnectionDraft(connector);
    expect(draft.config).toEqual({
      base_url: "", client_id: "", verify_tls: true, write_enabled: true, destructive_enabled: false,
    });
    expect(draft.secrets).toEqual({ client_secret: "", client_key: "", client_cert: "" });
    expect(simpleSecretFields(connector)).toEqual(["client_secret", "client_key", "client_cert"]);
    expect(simpleSecretLabel(connector, "client_secret")).toBe("Client secret");

    render(<Harness connector={connector} />);
    const url = screen.getByLabelText("Base URL") as HTMLInputElement;
    const clientId = screen.getByLabelText("Client ID") as HTMLInputElement;
    const clientSecret = screen.getByLabelText("Client secret") as HTMLInputElement;
    expect(screen.queryByLabelText("Username")).toBeNull();
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.queryByLabelText("Client Key")).toBeNull();
    expect(screen.queryByLabelText("Client Cert")).toBeNull();
    expect(url.type).toBe("url");
    expect(url.autocomplete).toBe("url");
    expect(clientId.autocomplete).toBe("username");
    expect(clientSecret.type).toBe("password");
    expect(clientSecret.autocomplete).toBe("new-password");
    expect(screen.queryByText(/verify_tls|write_enabled|destructive_enabled|ignored_optional|Secret name|Saved credential/i)).toBeNull();

    fireEvent.change(url, { target: { value: "https://fod.example.test" } });
    fireEvent.change(clientId, { target: { value: "fod-client-id" } });
    fireEvent.change(clientSecret, { target: { value: "fod-client-secret" } });
    const complete = {
      config: {
        base_url: "https://fod.example.test", client_id: "fod-client-id", verify_tls: true,
        write_enabled: false, destructive_enabled: true,
      },
      secrets: { client_secret: "fod-client-secret" },
    };
    expect(validateSimpleConnection(connector, complete)).toEqual([]);
    expect(buildSimpleConnectionPayload(connector, complete)).toEqual({
      config: {
        base_url: "https://fod.example.test", client_id: "fod-client-id", verify_tls: true,
        write_enabled: true, destructive_enabled: false,
      },
      secrets: { client_secret: "fod-client-secret" },
    });
  });

  it("keeps write_enabled false when every non-destructive action is read-only", () => {
    const connector: ConnectorManifest = {
      ...schemaManifest("forcepoint_dlp", {
        base_url: { type: "string" },
        write_enabled: { type: "boolean", default: true },
        destructive_enabled: { type: "boolean", default: true },
      }, ["base_url"]),
      operations: [{ name: "read_items", classification: "read", inputSchema: { type: "object" } }],
      actions: [
        { name: "export_report", classification: "read", inputSchema: { type: "object" } },
        { name: "purge_project", classification: "destructive", inputSchema: { type: "object" } },
      ],
    };

    const draft = createSimpleConnectionDraft(connector);
    expect(draft.config).toMatchObject({ write_enabled: false, destructive_enabled: false });
    expect(buildSimpleConnectionPayload(connector, {
      config: { base_url: "https://dlp.example.test" },
      secrets: {},
    }).config).toMatchObject({ write_enabled: false, destructive_enabled: false });
  });

  it("keeps SSC enrollment-only webhook and mTLS secrets out of creation", () => {
    const connector: ConnectorManifest = {
      ...schemaManifest("fortify_ssc", {
        base_url: { type: "string" },
        api_token: secretRef(),
        webhook_secret: secretRef(true),
        client_key: secretRef(true),
        client_cert: secretRef(true),
      }, ["base_url", "api_token"]),
      enrollment: {
        oauth: { supported: false, scopes: [] },
        secretFields: ["api_token", "webhook_secret", "client_key", "client_cert"],
      },
    };
    expect(simpleSecretFields(connector)).toEqual(["api_token", "webhook_secret", "client_key", "client_cert"]);
    const { container } = render(<Harness connector={connector} />);
    expect(Array.from(container.querySelectorAll("input"), (input) => input.getAttribute("aria-label"))).toEqual([
      "Base URL",
      "API token",
    ]);
    expect(screen.queryByLabelText("Webhook Secret")).toBeNull();
    expect(screen.queryByLabelText("Client Key")).toBeNull();
    expect(screen.queryByLabelText("Client Cert")).toBeNull();
    const complete = {
      config: { base_url: "https://ssc.example.test" },
      secrets: { api_token: "ssc-token" },
    };
    expect(validateSimpleConnection(connector, complete)).toEqual([]);
    expect(buildSimpleConnectionPayload(connector, complete)).toEqual(complete);
  });

  it("supports a base URL and required API key with accessible validation", () => {
    const connector = manifest("example", {
      type: "object",
      properties: {
        baseUrl: { type: "string" },
        api_key: { type: "string", writeOnly: true, minLength: 8 },
        write_enabled: { type: "boolean", default: true },
        destructive_enabled: { type: "boolean", default: true },
      },
      required: ["baseUrl", "api_key"],
    });
    const draft = createSimpleConnectionDraft(connector);
    expect(draft.config).toEqual({ baseUrl: "", write_enabled: false, destructive_enabled: false });
    expect(validateSimpleConnection(connector, draft)).toEqual([
      "Base URL is required.",
      "API key is required.",
    ]);

    render(<Harness connector={connector} />);
    const url = screen.getByLabelText("Base URL") as HTMLInputElement;
    const key = screen.getByLabelText("API key") as HTMLInputElement;
    expect(url.required).toBe(true);
    expect(key.required).toBe(true);
    expect(key.minLength).toBe(8);
    expect(screen.queryByText("Base URL is required.")).toBeNull();
    expect(screen.queryByText("API key is required.")).toBeNull();
    expect(url.getAttribute("aria-invalid")).toBe("false");
    expect(url.getAttribute("aria-describedby")).toBeNull();

    fireEvent.blur(url);
    expect(url.getAttribute("aria-describedby")).toBe(screen.getByText("Base URL is required.").id);
    expect(url.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(url, { target: { value: "file:///tmp/not-a-server" } });
    expect(screen.getByText("Base URL must be a valid URL beginning with http:// or https://.")).toBeTruthy();
    fireEvent.change(url, { target: { value: "https://example.test" } });
    fireEvent.blur(key);
    expect(screen.getByText("API key is required.")).toBeTruthy();
    fireEvent.change(key, { target: { value: "secret-api-key" } });
    expect(screen.queryByText(/is required/)).toBeNull();
  });

  it("shows only the token required by the hidden conditional authentication default", () => {
    const connector = manifest("jira/cloud", {
      type: "object",
      properties: {
        auth_method: { type: "string", enum: ["basic", "bearer"], default: "basic" },
        api_token: {
          type: "string",
          writeOnly: true,
          "x-required-when": { field: "auth_method", equals: "basic" },
        },
        access_token: {
          type: "string",
          writeOnly: true,
          "x-required-when": { field: "auth_method", equals: "bearer" },
        },
      },
    }, "Jira Cloud");
    const draft = createSimpleConnectionDraft(connector);
    expect(draft.config).toEqual({ auth_method: "basic" });
    expect(simpleSecretFields(connector)).toEqual(["api_token", "access_token"]);
    expect(validateSimpleConnection(connector, draft)).toEqual(["API token is required."]);

    render(<Harness connector={connector} initial={draft} />);
    expect(screen.getByLabelText("API token")).toBeTruthy();
    expect(screen.queryByLabelText("Access token")).toBeNull();
    expect(screen.queryByText(/auth_method|Authentication method|basic|bearer/)).toBeNull();
    fireEvent.change(screen.getByLabelText("API token"), { target: { value: "jira-token" } });
    expect(buildSimpleConnectionPayload(connector, {
      config: { auth_method: "basic" },
      secrets: { api_token: "jira-token", access_token: "must-not-leak" },
    })).toEqual({
      config: { auth_method: "basic" },
      secrets: { api_token: "jira-token" },
    });

    cleanup();
    const bearer = { config: { auth_method: "bearer" }, secrets: { api_token: "", access_token: "" } };
    render(<Harness connector={connector} initial={bearer} />);
    expect(screen.queryByLabelText("API token")).toBeNull();
    expect((screen.getByLabelText("Access token") as HTMLInputElement).required).toBe(true);
    expect(validateSimpleConnection(connector, bearer)).toEqual(["Access token is required."]);
  });

  it("renders a human control for an unknown required string", () => {
    const connector = manifest("custom", {
      type: "object",
      properties: {
        base_url: { type: "string" },
        region: { type: "string", title: "Internal region" },
      },
      required: ["base_url", "region"],
    });
    const draft = createSimpleConnectionDraft(connector);
    expect(draft.config).toEqual({ base_url: "", region: "" });
    render(<Harness connector={connector} initial={draft} />);
    expect(screen.queryByRole("alert")).toBeNull();
    const region = screen.getByLabelText("Internal Region") as HTMLInputElement;
    fireEvent.change(region, { target: { value: "eu-west" } });
    expect(region.value).toBe("eu-west");
    expect(screen.queryByText(/region\.|base_url|cannot be inferred safely/)).toBeNull();

    const complete = { config: { base_url: "https://example.test", region: "eu-west" }, secrets: {} };
    expect(validateSimpleConnection(connector, complete)).toEqual([]);
    expect(buildSimpleConnectionPayload(connector, complete)).toEqual(complete);
  });

  it("keeps the unavailable error for a genuinely unreadable schema", () => {
    const connector = manifest("broken", {
      type: "object",
      properties: { credential: { $ref: "#/$defs/Missing" } },
      required: ["credential"],
    });
    render(<Harness connector={connector} />);
    expect(screen.getByRole("alert").textContent).toContain("Simple setup is unavailable");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(validateSimpleConnection(connector, createSimpleConnectionDraft(connector))).toEqual([
      "Simple setup is unavailable because this connector requires additional settings that cannot be inferred safely.",
    ]);
  });

  it("maps nested known fields without rendering their technical paths", () => {
    const connector = manifest("nested", {
      type: "object",
      properties: {
        connection: {
          type: "object",
          properties: {
            server_url: { type: "string" },
            credentials: {
              type: "object",
              properties: {
                login: { type: "string" },
                password: { type: "string", writeOnly: true },
              },
              required: ["login", "password"],
            },
            retries: { type: "integer", default: 3 },
          },
          required: ["server_url", "credentials", "retries"],
        },
        mode: { type: "string", const: "safe" },
      },
      required: ["connection", "mode"],
    });
    const draft = createSimpleConnectionDraft(connector);
    expect(draft.config).toEqual({
      connection: { server_url: "", credentials: { login: "" }, retries: 3 },
      mode: "safe",
    });
    expect(draft.secrets).toEqual({ "connection.credentials.password": "" });
    render(<Harness connector={connector} initial={draft} />);
    expect(screen.queryByText(/connection|credentials|server_url|retries|mode/i)).toBeNull();

    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://nested.example.test" } });
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "nested-user" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "nested-password" } });
    expect(buildSimpleConnectionPayload(connector, {
      config: {
        connection: { server_url: "https://nested.example.test", credentials: { login: "nested-user" }, retries: 3 },
        mode: "safe",
      },
      secrets: { "connection.credentials.password": "nested-password" },
    })).toEqual({
      config: {
        connection: { server_url: "https://nested.example.test", credentials: { login: "nested-user" }, retries: 3 },
        mode: "safe",
      },
      secrets: { "connection.credentials.password": "nested-password" },
    });
  });

  it("supports Archer instance_name without exposing unsupported settings", () => {
    const connector = schemaManifest("archer", {
      base_url: { type: "string" },
      instance_name: { type: "string", title: "Instance Name", minLength: 1 },
      user: { type: "string" },
      password: secretRef(),
      auth_mode: { type: "string", enum: ["session", "domain_session"], default: "session" },
      client_cert: secretRef(true),
      client_key: secretRef(true),
    }, ["base_url", "instance_name", "user", "password"]);
    const draft = createSimpleConnectionDraft(connector);
    expect(draft.config).toMatchObject({ base_url: "", instance_name: "", user: "", auth_mode: "session" });
    expect(draft.secrets).toEqual({ password: "" });
    render(<Harness connector={connector} initial={draft} />);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(screen.getByLabelText("Instance Name"), { target: { value: "risk-register" } });
    expect((screen.getByLabelText("Instance Name") as HTMLInputElement).value).toBe("risk-register");

    const complete: SimpleConnectionDraft = {
      config: { ...draft.config, base_url: "https://archer.example.test", instance_name: "risk-register", user: "analyst" },
      secrets: { password: "archer-password" },
    };
    expect(validateSimpleConnection(connector, complete)).toEqual([]);
    expect(buildSimpleConnectionPayload(connector, complete)).toEqual(complete);
  });

  it("supports Invicti user_id as a non-secret credential identifier", () => {
    const connector = schemaManifest("invicti_enterprise", {
      base_url: { type: "string" },
      user_id: { type: "string", title: "User Id", minLength: 1 },
      api_token: secretRef(),
      client_cert: secretRef(true),
      client_key: secretRef(true),
    }, ["base_url", "user_id", "api_token"]);
    const draft = createSimpleConnectionDraft(connector);
    expect(draft.config).toMatchObject({ base_url: "", user_id: "" });
    expect(draft.secrets).toEqual({ api_token: "" });
    render(<Harness connector={connector} initial={draft} />);
    expect(screen.getByLabelText("User ID")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();

    const complete: SimpleConnectionDraft = {
      config: { ...draft.config, base_url: "https://invicti.example.test", user_id: "invicti-user" },
      secrets: { api_token: "invicti-token" },
    };
    expect(validateSimpleConnection(connector, complete)).toEqual([]);
    expect(buildSimpleConnectionPayload(connector, complete)).toEqual(complete);
  });

  it("supports Mend api_version and a required unknown SecretRef user_key", () => {
    const connector = schemaManifest("mend_sca", {
      api_version: { type: "string", enum: ["3.0", "2.0"], title: "Api Version" },
      base_url: { type: "string", default: "https://api-saas.mend.io" },
      email: { type: "string", minLength: 3 },
      user_key: secretRef(),
      org_token: secretRef(true),
      client_cert: secretRef(true),
      client_key: secretRef(true),
    }, ["api_version", "email", "user_key"]);
    const draft = createSimpleConnectionDraft(connector);
    expect(draft.config.api_version).toBeUndefined();
    expect(draft.config.email).toBe("");
    expect(draft.secrets).toEqual({ user_key: "" });
    render(<Harness connector={connector} initial={draft} />);
    expect(screen.getByLabelText("API Version").getAttribute("role")).toBe("combobox");
    expect(screen.getByLabelText("User Key")).toBeTruthy();
    expect(screen.queryByLabelText("Ref")).toBeNull();
    expect(screen.queryByLabelText("Org Token")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

    const complete: SimpleConnectionDraft = {
      config: { ...draft.config, api_version: "3.0", email: "mend@example.test" },
      secrets: { user_key: "mend-user-key" },
    };
    expect(validateSimpleConnection(connector, complete)).toEqual([]);
    expect(buildSimpleConnectionPayload(connector, complete)).toEqual(complete);
  });

  it("supports Prisma editions while optional suppression and nullable fields stay inactive", () => {
    const connector = schemaManifest("prisma_cloud", {
      base_url: { type: "string" },
      editions: {
        type: "array",
        title: "Editions",
        items: { type: "string", enum: ["cspm", "compute"] },
        minItems: 1,
        maxItems: 2,
      },
      compute_username: { anyOf: [{ type: "string" }, { type: "null" }], default: null },
      compute_password: secretRef(true),
      cspm_access_key_secret: secretRef(true),
      suppression: {
        anyOf: [{
          type: "object",
          properties: {
            action: { type: "string", const: "snooze_alert" },
            args: {
              type: "object",
              properties: {
                alert_id: { type: "string" },
                dismiss_until: { type: "string" },
                note: { type: "string" },
              },
              required: ["alert_id", "dismiss_until", "note"],
            },
          },
          required: ["action", "args"],
        }, { type: "null" }],
        default: null,
      },
      client_cert: secretRef(true),
      client_key: secretRef(true),
    }, ["base_url", "editions"]);
    const draft = createSimpleConnectionDraft(connector);
    expect(draft.config.editions).toEqual([]);
    expect(draft.config.suppression).toBeNull();
    expect(draft.secrets).toEqual({ compute_password: "" });
    expect(validateSimpleConnection(connector, draft)).toEqual([
      "Base URL is required.",
      "Editions must include at least 1 item.",
    ]);
    render(<Harness connector={connector} initial={draft} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/suppression|alert_id|dismiss_until|reversal/i)).toBeNull();
    expect(screen.queryByLabelText("Cspm Access Key Secret")).toBeNull();
    fireEvent.change(screen.getAllByLabelText("Base URL")[0], { target: { value: "https://prisma.example.test" } });
    fireEvent.click(screen.getByLabelText("Editions: CSPM"));
    expect(screen.getByLabelText("Editions: CSPM").getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText(/is required|must include at least/)).toBeNull();

    const complete: SimpleConnectionDraft = {
      config: { ...draft.config, base_url: "https://prisma.example.test", editions: ["cspm"] },
      secrets: { compute_password: "" },
    };
    expect(validateSimpleConnection(connector, complete)).toEqual([]);
    expect(validateSimpleConnection(connector, {
      ...complete,
      config: { ...complete.config, editions: ["unknown"] },
    })).toEqual(["Editions 1 has an invalid selection."]);
    expect(buildSimpleConnectionPayload(connector, complete)).toEqual({ config: complete.config, secrets: {} });
  });

  it("routes required F5 SecretRef usernames through secrets", () => {
    const connector = schemaManifest("f5_bigip", {
      base_url: { type: "string" },
      username: secretRef(),
      password: secretRef(),
      partition: { type: "string", default: "Common" },
    }, ["base_url", "username", "password"]);
    const draft = createSimpleConnectionDraft(connector);
    expect(draft.config).toEqual({ base_url: "", partition: "Common" });
    expect(draft.secrets).toEqual({ username: "", password: "" });
    render(<Harness connector={connector} initial={draft} />);
    const username = screen.getByLabelText("Username") as HTMLInputElement;
    expect(username.type).toBe("text");
    expect(username.autocomplete).toBe("username");
    expect((screen.getByLabelText("Password") as HTMLInputElement).type).toBe("password");
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://f5.example.test" } });
    fireEvent.change(username, { target: { value: "f5-user" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "f5-password" } });
    const complete: SimpleConnectionDraft = {
      config: { base_url: "https://f5.example.test", partition: "Common" },
      secrets: { username: "f5-user", password: "f5-password" },
    };
    expect(validateSimpleConnection(connector, complete)).toEqual([]);
    expect(buildSimpleConnectionPayload(connector, complete)).toEqual(complete);
  });

  it("exposes optional Nessus API keys without inventing a credential requirement", () => {
    const connector = schemaManifest("nessus", {
      base_url: { type: "string" },
      access_key: secretRef(true),
      secret_key: secretRef(true),
      username: { anyOf: [{ type: "string" }, { type: "null" }], default: null },
      password: secretRef(true),
    }, ["base_url"]);
    connector.auth = ["api_keys", "username_password_session"];
    const draft = createSimpleConnectionDraft(connector);
    expect(draft.secrets).toEqual({ access_key: "", secret_key: "", password: "" });
    expect(validateSimpleConnection(connector, draft)).toEqual(["Base URL is required."]);
    render(<Harness connector={connector} initial={draft} />);
    expect((screen.getByLabelText("Access key") as HTMLInputElement).type).toBe("password");
    expect((screen.getByLabelText("Secret key") as HTMLInputElement).type).toBe("password");
    expect(screen.getByText(/Declared authentication: API keys, username\/password session/)).toBeTruthy();
    expect(screen.getByText(/optional fields may remain empty/)).toBeTruthy();
  });

  it("supports SMTP host/from_address and routes optional username/password through secrets", () => {
    const connector = schemaManifest("smtp", {
      base_url: { type: "string", default: "" },
      host: { type: "string", title: "Host", minLength: 1 },
      from_address: { type: "string", title: "From Address", minLength: 3 },
      username: secretRef(true),
      password: secretRef(true),
      port: { type: "integer", default: 587 },
      security: { type: "string", enum: ["starttls", "ssl"], default: "starttls" },
    }, ["host", "from_address"]);
    connector.auth = ["optional_smtp_auth"];
    const draft = createSimpleConnectionDraft(connector);
    expect(draft.config).toMatchObject({ host: "", from_address: "", port: 587, security: "starttls" });
    expect(draft.config.username).toBeUndefined();
    expect(draft.secrets).toEqual({ username: "", password: "" });
    render(<Harness connector={connector} initial={draft} />);
    expect(screen.getByLabelText("Host")).toBeTruthy();
    expect(screen.getByLabelText("From email address")).toBeTruthy();
    const username = screen.getByLabelText("Username") as HTMLInputElement;
    expect(username.type).toBe("text");
    expect(username.autocomplete).toBe("username");
    expect(screen.getByText(/Declared authentication: optional SMTP authentication/)).toBeTruthy();
    expect(screen.getByText(/Optional credential fields: Username, Password/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();

    const complete: SimpleConnectionDraft = {
      config: { ...draft.config, host: "smtp.example.test", from_address: "alerts@example.test" },
      secrets: { username: "smtp-user", password: "smtp-password" },
    };
    expect(validateSimpleConnection(connector, complete)).toEqual([]);
    expect(buildSimpleConnectionPayload(connector, complete)).toEqual({
      config: { host: "smtp.example.test", from_address: "alerts@example.test", port: 587, security: "starttls" },
      secrets: complete.secrets,
    });
    expect(validateSimpleConnection(connector, {
      ...complete,
      config: { ...complete.config, from_address: "not-an-email" },
    })).toEqual(["From email address must be a valid email address."]);
  });

  it.each([
    ["github", "personal_access_token", "Personal access token", "https://api.github.com"],
    ["gitlab", "access_token", "Access token", "https://gitlab.com/api/v4"],
  ])("shows optional %s credentials needed by model-only authentication", (kind, field, label, baseUrl) => {
    const connector = schemaManifest(kind, {
      base_url: { type: "string", default: baseUrl },
      [field]: secretRef(true),
      client_id: { anyOf: [{ type: "string" }, { type: "null" }], default: null },
      client_cert: secretRef(true),
      client_key: secretRef(true),
    });
    const draft = createSimpleConnectionDraft(connector);
    expect(draft.secrets).toEqual({ [field]: "" });
    expect(validateSimpleConnection(connector, draft)).toEqual([]);
    render(<Harness connector={connector} initial={draft} />);
    expect(screen.getByLabelText(label)).toBeTruthy();
    expect(screen.queryByLabelText("Client Cert")).toBeNull();
    expect(screen.queryByLabelText("Client Key")).toBeNull();
    fireEvent.change(screen.getByLabelText(label), { target: { value: `${kind}-token` } });
    expect(buildSimpleConnectionPayload(connector, {
      config: draft.config,
      secrets: { [field]: `${kind}-token` },
    })).toEqual({
      config: { base_url: baseUrl, client_id: null },
      secrets: { [field]: `${kind}-token` },
    });
  });

  it("validates numeric array editing states and integer items", () => {
    const connector = schemaManifest("numeric_array", {
      ports: { type: "array", title: "Ports", items: { type: "integer" }, minItems: 1 },
    }, ["ports"]);
    render(<Harness connector={connector} />);
    fireEvent.click(screen.getByRole("button", { name: "Add Ports" }));
    const port = screen.getByLabelText("Ports 1") as HTMLInputElement;
    expect(port.type).toBe("number");
    expect(port.value).toBe("");
    expect(screen.queryByText("Ports 1 is required.")).toBeNull();
    fireEvent.blur(port);
    expect(screen.getByText("Ports 1 is required.")).toBeTruthy();
    expect(validateSimpleConnection(connector, { config: { ports: [""] }, secrets: {} })).toEqual([
      "Ports 1 is required.",
    ]);

    fireEvent.change(port, { target: { value: "1.5" } });
    expect(screen.getByText("Ports 1 must be a whole number.")).toBeTruthy();
    expect(validateSimpleConnection(connector, { config: { ports: [Number.NaN] }, secrets: {} })).toEqual([
      "Ports 1 must be a number.",
    ]);
    expect(validateSimpleConnection(connector, { config: { ports: [Number.POSITIVE_INFINITY] }, secrets: {} })).toEqual([
      "Ports 1 must be a number.",
    ]);
    expect(validateSimpleConnection(connector, { config: { ports: ["443"] }, secrets: {} })).toEqual([
      "Ports 1 must be a number.",
    ]);

    fireEvent.change(port, { target: { value: "443" } });
    expect(screen.queryByText(/Ports 1 .*required|Ports 1 must/)).toBeNull();
    const complete = { config: { ports: [443] }, secrets: {} };
    expect(validateSimpleConnection(connector, complete)).toEqual([]);
    expect(buildSimpleConnectionPayload(connector, complete)).toEqual(complete);
  });

  it("uses boolean checkboxes and rejects non-boolean array items", () => {
    const connector = schemaManifest("boolean_array", {
      flags: { type: "array", title: "Flags", items: { type: "boolean" }, minItems: 1 },
    }, ["flags"]);
    render(<Harness connector={connector} />);
    fireEvent.click(screen.getByRole("button", { name: "Add Flags" }));
    const flag = screen.getByLabelText("Flags 1");
    expect(flag.getAttribute("role")).toBe("checkbox");
    expect(flag.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(flag);
    expect(flag.getAttribute("aria-checked")).toBe("true");
    expect(validateSimpleConnection(connector, { config: { flags: ["true"] }, secrets: {} })).toEqual([
      "Flags 1 must be true or false.",
    ]);
    const complete = { config: { flags: [true] }, secrets: {} };
    expect(validateSimpleConnection(connector, complete)).toEqual([]);
    expect(buildSimpleConnectionPayload(connector, complete)).toEqual(complete);
  });

  it("rejects empty and non-string primitive array items", () => {
    const connector = schemaManifest("string_array", {
      names: { type: "array", title: "Names", items: { type: "string" }, minItems: 1 },
    }, ["names"]);
    expect(validateSimpleConnection(connector, { config: { names: [""] }, secrets: {} })).toEqual([
      "Names 1 is required.",
    ]);
    expect(validateSimpleConnection(connector, { config: { names: [42] }, secrets: {} })).toEqual([
      "Names 1 must be text.",
    ]);
  });

  it("uses enrollment secret metadata instead of credential-looking names alone", () => {
    const connector: ConnectorManifest = {
      ...schemaManifest("metadata", {
        identity: { type: "string" },
        password: { type: "string" },
      }, ["identity", "password"]),
      enrollment: { oauth: { supported: false, scopes: [] }, secretFields: ["identity"] },
    };
    const draft = createSimpleConnectionDraft(connector);
    expect(draft.config).toEqual({ password: "" });
    expect(draft.secrets).toEqual({ identity: "" });
    const complete = { config: { password: "not-a-secret" }, secrets: { identity: "brokered-value" } };
    expect(validateSimpleConnection(connector, complete)).toEqual([]);
    expect(buildSimpleConnectionPayload(connector, complete)).toEqual(complete);
  });
});
