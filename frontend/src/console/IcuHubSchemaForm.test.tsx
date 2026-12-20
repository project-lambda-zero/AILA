// @vitest-environment jsdom

import { useRef, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { JsonSchema } from "../api/icuhub";
import IcuHubSchemaForm, { initialConfig, validateConfig } from "./IcuHubSchemaForm";
import type { SecretInputMap } from "./IcuHubSchemaForm";

const schema: JsonSchema = {
  type: "object",
  properties: {
    verify_tls: { type: "boolean", title: "Verify TLS", default: true },
    timeout_s: {
      type: "number",
      title: "Request timeout",
      default: 30,
      exclusiveMinimum: 0,
    },
    nickname: { type: ["string", "null"], title: "Nickname" },
    labels: { type: "array", title: "Labels", items: { type: "string" } },
    advanced: {
      type: "object",
      title: "Advanced",
      properties: { enabled: { type: "boolean", title: "Enabled" } },
    },
  },
};

function Harness({ rootSchema = schema, onValue = () => undefined }: {
  rootSchema?: JsonSchema;
  onValue?: (value: Record<string, unknown>) => void;
}) {
  const [value, setValue] = useState<Record<string, unknown>>(() => initialConfig(rootSchema));
  const [secretValuePresence, setSecretValuePresence] = useState<Record<string, boolean>>({});
  const [secretNamePresence, setSecretNamePresence] = useState<Record<string, boolean>>({});
  const secrets = useRef<SecretInputMap>(new Map());
  const secretNames = useRef<SecretInputMap>(new Map());
  onValue(value);
  return (
    <IcuHubSchemaForm
      root={rootSchema}
      value={value}
      onChange={setValue}
      secretInputs={secrets}
      secretNameInputs={secretNames}
      secretValuePresence={secretValuePresence}
      secretNamePresence={secretNamePresence}
      onSecretValuePresenceChange={(field, present) => setSecretValuePresence((current) => ({ ...current, [field]: present }))}
      onSecretNamePresenceChange={(field, present) => setSecretNamePresence((current) => ({ ...current, [field]: present }))}
      credentials={[]}
      secretSelections={{}}
      onSecretSelectionChange={() => undefined}
    />
  );
}

afterEach(() => cleanup());

describe("ICUHUB schema optional presence", () => {
  it("leaves optional defaults absent until requested and normalizes nullable type unions", () => {
    let current: Record<string, unknown> = {};
    render(<Harness onValue={(value) => { current = value; }} />);

    expect(current).toEqual({});
    expect(validateConfig(schema, current)).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Add Verify TLS" }));
    const verify = screen.getByRole("checkbox", { name: "Verify TLS" });
    expect(verify.getAttribute("aria-checked")).toBe("true");
    expect(current).toEqual({ verify_tls: true });
    fireEvent.click(verify);
    expect(current.verify_tls).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Remove Verify TLS" }));
    expect(current).not.toHaveProperty("verify_tls");
    fireEvent.click(screen.getByRole("button", { name: "Add Verify TLS" }));
    expect(current.verify_tls).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Add Nickname" }));
    expect(current).toHaveProperty("nickname", null);
    const emptyToggle = screen.getByRole("checkbox", { name: "Nickname: no value" });
    expect(emptyToggle.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("checkbox", { name: "null" })).toBeNull();
    fireEvent.click(emptyToggle);
    fireEvent.change(screen.getByLabelText("Nickname"), { target: { value: "Alice" } });
    expect(current.nickname).toBe("Alice");
    fireEvent.click(screen.getByRole("button", { name: "Remove Nickname" }));
    expect(current).not.toHaveProperty("nickname");

    fireEvent.click(screen.getByRole("button", { name: "Add Labels" }));
    expect(current).toHaveProperty("labels", []);
    fireEvent.click(screen.getByRole("button", { name: "Remove Labels" }));
    expect(current).not.toHaveProperty("labels");

    fireEvent.click(screen.getByRole("button", { name: "Add Advanced" }));
    expect(current).toHaveProperty("advanced", {});
    fireEvent.click(screen.getByRole("button", { name: "Remove Advanced" }));
    expect(current).not.toHaveProperty("advanced");

    expect(current).not.toHaveProperty("timeout_s");
    fireEvent.click(screen.getByRole("button", { name: "Add Request timeout" }));
    expect(current).toHaveProperty("timeout_s", 30);
    expect(validateConfig(schema, current)).toEqual([]);
  });

  it("marks required fields and puts plain-language URL errors beside the control", () => {
    const urlSchema: JsonSchema = {
      type: "object",
      properties: {
        base_url: { type: "string", title: "Base URL", description: "The product's HTTPS endpoint." },
      },
      required: ["base_url"],
    };
    render(<Harness rootSchema={urlSchema} />);
    const input = screen.getByLabelText("Base URL") as HTMLInputElement;
    expect(input.type).toBe("url");
    expect(input.required).toBe(true);
    expect(screen.getByText("(required)")).toBeTruthy();
    expect(screen.getByText("Base URL: is required.")).toBeTruthy();

    fireEvent.change(input, { target: { value: "not a URL" } });
    const error = screen.getByText("Base URL: must be a valid URL beginning with http:// or https://.");
    expect(input.getAttribute("aria-describedby")).toContain(error.id);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.body.textContent).not.toMatch(/exclusiveMinimum|minItems|maxLength/);

    fireEvent.change(input, { target: { value: "ftp://vendor.example.test" } });
    expect(screen.getByText("Base URL: must be a valid URL beginning with http:// or https://.")).toBeTruthy();
    fireEvent.change(input, { target: { value: "https://vendor.example.test/base" } });
    expect(screen.queryByText(/must be a valid URL/)).toBeNull();
    expect(validateConfig(urlSchema, { base_url: "https://vendor.example.test/base" })).toEqual([]);
  });
});
