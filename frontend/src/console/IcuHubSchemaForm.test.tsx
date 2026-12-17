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

function Harness({ onValue }: { onValue: (value: Record<string, unknown>) => void }) {
  const [value, setValue] = useState<Record<string, unknown>>(() => initialConfig(schema));
  const secrets = useRef<SecretInputMap>(new Map());
  const secretNames = useRef<SecretInputMap>(new Map());
  onValue(value);
  return (
    <IcuHubSchemaForm
      root={schema}
      value={value}
      onChange={setValue}
      secretInputs={secrets}
      secretNameInputs={secretNames}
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
    fireEvent.click(screen.getByRole("button", { name: "set Verify TLS" }));
    const verify = screen.getByRole("checkbox", { name: "Verify TLS" });
    expect(verify.getAttribute("aria-checked")).toBe("true");
    expect(current).toEqual({ verify_tls: true });
    fireEvent.click(verify);
    expect(current.verify_tls).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "unset Verify TLS" }));
    expect(current).not.toHaveProperty("verify_tls");
    fireEvent.click(screen.getByRole("button", { name: "set Verify TLS" }));
    expect(current.verify_tls).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "set Nickname" }));
    expect(current).toHaveProperty("nickname", null);
    const nullToggle = screen.getByRole("checkbox", { name: "null" });
    expect(nullToggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(nullToggle);
    fireEvent.change(screen.getByLabelText("Nickname"), { target: { value: "Alice" } });
    expect(current.nickname).toBe("Alice");
    fireEvent.click(screen.getByRole("button", { name: "unset Nickname" }));
    expect(current).not.toHaveProperty("nickname");

    fireEvent.click(screen.getByRole("button", { name: "set Labels" }));
    expect(current).toHaveProperty("labels", []);
    fireEvent.click(screen.getByRole("button", { name: "unset Labels" }));
    expect(current).not.toHaveProperty("labels");

    fireEvent.click(screen.getByRole("button", { name: "set Advanced" }));
    expect(current).toHaveProperty("advanced", {});
    fireEvent.click(screen.getByRole("button", { name: "unset Advanced" }));
    expect(current).not.toHaveProperty("advanced");

    expect(current).not.toHaveProperty("timeout_s");
    fireEvent.click(screen.getByRole("button", { name: "set Request timeout" }));
    expect(current).toHaveProperty("timeout_s", 30);
    expect(validateConfig(schema, current)).toEqual([]);
  });
});
