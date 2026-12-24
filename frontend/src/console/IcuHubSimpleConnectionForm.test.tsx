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

function Harness({ connector, initial }: {
  connector: ConnectorManifest;
  initial?: SimpleConnectionDraft;
}) {
  const [value, setValue] = useState(() => initial ?? createSimpleConnectionDraft(connector));
  return <IcuHubSimpleConnectionForm manifest={connector} value={value} onChange={setValue} />;
}

afterEach(cleanup);

describe("ICUHUB simple connection setup", () => {
  it("supports Fortify FoD client credentials and hidden operation safety defaults", () => {
    const connector: ConnectorManifest = {
      ...manifest("fortify_fod", {
        type: "object",
        properties: {
          base_url: { type: "string", format: "uri" },
          client_id: { type: "string" },
          client_secret: { type: "string", writeOnly: true },
          verify_tls: { type: "boolean", default: true },
          write_enabled: { type: "boolean", default: false },
          destructive_enabled: { type: "boolean", default: true },
          ignored_optional: { type: "string" },
        },
        required: ["base_url", "client_id", "client_secret", "write_enabled", "destructive_enabled"],
      }, "Fortify FoD"),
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
    expect(draft.secrets).toEqual({ client_secret: "" });
    expect(simpleSecretFields(connector)).toEqual(["client_secret"]);
    expect(simpleSecretLabel(connector, "client_secret")).toBe("Client secret");

    render(<Harness connector={connector} />);
    const url = screen.getByLabelText("Base URL") as HTMLInputElement;
    const clientId = screen.getByLabelText("Client ID") as HTMLInputElement;
    const clientSecret = screen.getByLabelText("Client secret") as HTMLInputElement;
    expect(screen.queryByLabelText("Username")).toBeNull();
    expect(screen.queryByLabelText("Password")).toBeNull();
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
    expect(url.getAttribute("aria-describedby")).toBe(screen.getByText("Base URL is required.").id);
    expect(url.getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(url, { target: { value: "file:///tmp/not-a-server" } });
    expect(screen.getByText("Base URL must be a valid URL beginning with http:// or https://.")).toBeTruthy();
    fireEvent.change(url, { target: { value: "https://example.test" } });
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

  it("fails closed without exposing an unsupported required setting", () => {
    const connector = manifest("custom", {
      type: "object",
      properties: {
        base_url: { type: "string" },
        region: { type: "string", title: "Internal region" },
      },
      required: ["base_url", "region"],
    });
    render(<Harness connector={connector} />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Simple setup is unavailable");
    expect(alert.textContent).toContain("cannot be inferred safely");
    expect(alert.textContent).not.toMatch(/region|base_url|Internal/);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByLabelText("Base URL")).toBeNull();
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
});
