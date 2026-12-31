// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { JsonSchema } from "../../api/operations";
import OperationSchemaForm, {
  initialOperationArguments,
  validateOperationArguments,
} from "./OperationSchemaForm";
import { isOperationBinarySchema, serializeOperationBinaries } from "./operationBinary";

afterEach(cleanup);

const schema: JsonSchema = {
  type: "object",
  required: ["path", "body"],
  properties: {
    path: {
      type: "object",
      required: ["target_id"],
      properties: { target_id: { type: "string", minLength: 3 } },
    },
    query: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["safe", "fast"], default: "safe" },
        limit: { type: "integer", minimum: 1, default: 5 },
        note: { anyOf: [{ type: "string" }, { type: "null" }] },
      },
    },
    body: {
      type: "object",
      required: ["name", "checks", "evidence"],
      properties: {
        name: { type: "string", minLength: 3 },
        checks: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            required: ["enabled"],
            properties: { enabled: { type: "boolean", default: true } },
          },
        },
        evidence: { type: "string", format: "binary" },
      },
    },
  },
};

const forcepointGetIncidentsSchema: JsonSchema = {
  additionalProperties: false,
  allOf: [{
    if: { properties: { type: { const: "DISCOVERY" } }, required: ["type"] },
    then: { not: { anyOf: [
      { required: ["destination"] }, { required: ["policies"] }, { required: ["action"] },
      { required: ["source"] }, { required: ["endpoint_type"] }, { required: ["channel"] },
    ] } },
  }],
  oneOf: [{
    title: "ID mode",
    not: { anyOf: [
      { required: ["action"] }, { required: ["analyzed_by"] }, { required: ["assigned_to"] },
      { required: ["channel"] }, { required: ["destination"] }, { required: ["detected_by"] },
      { required: ["endpoint_type"] }, { required: ["event_id"] }, { required: ["from_date"] },
      { required: ["policies"] }, { required: ["remove_ignored_incidents"] }, { required: ["severity"] },
      { required: ["sort_by"] }, { required: ["source"] }, { required: ["status"] },
      { required: ["tag"] }, { required: ["to_date"] },
    ] },
    properties: { ids: { type: "array", minItems: 1, maxItems: 1000 } },
    required: ["type", "ids"],
  }, {
    title: "Filter mode",
    not: { required: ["ids"] },
    properties: {
      from_date: { type: "string", pattern: "^[0-9]{2}/[0-9]{2}/[0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2}$" },
      to_date: { type: "string", pattern: "^[0-9]{2}/[0-9]{2}/[0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2}$" },
    },
    required: ["type", "from_date", "to_date"],
  }],
  properties: {
    action: { anyOf: [{ type: "string", enum: ["AUDITED", "QUARANTINED", "BLOCKED"] }, { type: "null" }], default: null },
    from_date: { anyOf: [{ type: "string", pattern: "^[0-9]{2}/[0-9]{2}/[0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2}$" }, { type: "null" }], default: null },
    to_date: { anyOf: [{ type: "string", pattern: "^[0-9]{2}/[0-9]{2}/[0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2}$" }, { type: "null" }], default: null },
    ids: { anyOf: [{ type: "array", items: { anyOf: [{ type: "integer" }, { type: "string" }] }, minItems: 1, maxItems: 1000 }, { type: "null" }], default: null },
    remove_ignored_incidents: { type: "boolean", default: false },
    severity: { anyOf: [{ type: "string", enum: ["HIGH", "MEDIUM", "LOW"] }, { type: "null" }], default: null },
    sort_by: { anyOf: [{ type: "string", const: "INSERT_DATE" }, { type: "null" }], default: null },
    type: { type: "string", enum: ["INCIDENTS", "DISCOVERY"] },
  },
  required: ["type"],
  title: "GetIncidentsArgs",
  type: "object",
};

const forcepointIdExample = { ids: [373623, "373624"], type: "INCIDENTS" };
const forcepointWindowExample = {
  action: "BLOCKED",
  from_date: "30/11/2026 23:59:59",
  remove_ignored_incidents: false,
  severity: "HIGH",
  sort_by: "INSERT_DATE",
  to_date: "02/12/2026 00:00:00",
  type: "INCIDENTS",
};

describe("OperationSchemaForm", () => {
  it("initializes and validates released Forcepoint ID and window modes without forbidden null fields", () => {
    const initial = initialOperationArguments(forcepointGetIncidentsSchema);
    expect(initial).toEqual({ ids: [], type: "INCIDENTS" });
    expect(initial).not.toHaveProperty("from_date");
    expect(initial).not.toHaveProperty("action");
    expect(initial).not.toHaveProperty("remove_ignored_incidents");

    expect(validateOperationArguments(forcepointGetIncidentsSchema, forcepointIdExample)).toEqual([]);
    expect(validateOperationArguments(forcepointGetIncidentsSchema, forcepointWindowExample)).toEqual([]);
    expect(validateOperationArguments(forcepointGetIncidentsSchema, {
      ...forcepointIdExample,
      from_date: null,
    })).toContain("arguments must match exactly one declared schema variant.");
    expect(validateOperationArguments(forcepointGetIncidentsSchema, {
      ...forcepointWindowExample,
      ids: null,
    })).toContain("arguments must match exactly one declared schema variant.");
  });

  it("initializes defaults and validates required, nested, nullable, and binary values", () => {
    const initial = initialOperationArguments(schema);
    expect(initial).toEqual({
      path: { target_id: "" },
      query: { mode: "safe", limit: 5 },
      body: { name: "", checks: [], evidence: undefined },
    });
    expect(validateOperationArguments(schema, initial)).toEqual(expect.arrayContaining([
      "path.target_id requires at least 3 character(s).",
      "body.checks requires at least 1 item(s).",
      "body.evidence requires a file.",
    ]));

    const file = new File(["evidence"], "sample.bin", { type: "application/octet-stream" });
    const valid = {
      path: { target_id: "target-1" },
      query: { mode: "fast", limit: 2, note: null },
      body: { name: "sample", checks: [{ enabled: true }], evidence: file },
    };
    expect(validateOperationArguments(schema, valid)).toEqual([]);
    expect(validateOperationArguments(schema, {
      ...valid,
      query: { ...valid.query, note: 42 },
    })).toContain("query.note must be a string.");
  });

  it("keeps valid controlled input while surfacing validation errors", () => {
    const onChange = vi.fn();
    function Harness() {
      const [value, setValue] = useState<Record<string, unknown>>(() => initialOperationArguments(schema));
      return (
        <OperationSchemaForm
          root={schema}
          value={value}
          onChange={(next) => {
            onChange(next);
            setValue(next);
          }}
          showErrors
        />
      );
    }
    render(<Harness />);

    const target = screen.getByLabelText("target id") as HTMLInputElement;
    fireEvent.change(target, { target: { value: "ab" } });
    expect(screen.getByText("path.target_id requires at least 3 character(s).")).toBeTruthy();
    fireEvent.change(target, { target: { value: "target-9" } });
    expect(target.value).toBe("target-9");
    expect(screen.queryByText("path.target_id requires at least 3 character(s).")).toBeNull();

    fireEvent.click(screen.getByText("add item"));
    expect(screen.getByRole("checkbox", { name: "enabled" })).toBeTruthy();
    const fileInput = screen.getByLabelText("evidence") as HTMLInputElement;
    const file = new File(["abc"], "evidence.bin", { type: "application/octet-stream" });
    fireEvent.change(fileInput, { target: { files: [file] } });
    expect(screen.getByText("evidence.bin")).toBeTruthy();
    expect(screen.queryByText("body.evidence requires a file.")).toBeNull();
    expect(onChange).toHaveBeenCalled();
  });

  it("recognizes contentMediaType-only FastAPI uploads as real Files", () => {
    const mediaSchema: JsonSchema = {
      type: "object",
      required: ["payload"],
      properties: {
        payload: { type: "string", contentMediaType: "application/pdf" },
      },
    };
    expect(isOperationBinarySchema(mediaSchema.properties?.payload ?? {})).toBe(true);
    expect(isOperationBinarySchema({ type: "string", format: "binary" })).toBe(true);
    expect(isOperationBinarySchema({ type: "string" })).toBe(false);

    let latest = initialOperationArguments(mediaSchema);
    expect(validateOperationArguments(mediaSchema, latest)).toContain("payload requires a file.");
    function Harness() {
      const [value, setValue] = useState<Record<string, unknown>>(latest);
      return (
        <OperationSchemaForm
          root={mediaSchema}
          value={value}
          onChange={(next) => {
            latest = next;
            setValue(next);
          }}
          showErrors
        />
      );
    }
    render(<Harness />);
    const input = screen.getByLabelText("payload") as HTMLInputElement;
    expect(input.type).toBe("file");
    const file = new File(["%PDF"], "report.pdf", { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [file] } });

    expect(validateOperationArguments(mediaSchema, latest)).toEqual([]);
    const serialized = serializeOperationBinaries(latest);
    expect(serialized.arguments.payload).toEqual({
      __aila_binary__: { name: "report.pdf", size: 4, media_type: "application/pdf" },
    });
    expect(serialized.files["/payload"]).toBe(file);
    expect(screen.queryByText("payload requires a file.")).toBeNull();
  });

  it("supports nullable controls and typed dynamic object values", () => {
    const dynamic: JsonSchema = {
      type: "object",
      required: ["maybe", "metadata"],
      properties: {
        maybe: { type: ["string", "null"] },
        metadata: { type: "object", additionalProperties: true },
      },
    };
    expect(validateOperationArguments(dynamic, { maybe: null, metadata: { arbitrary: { nested: [1, true] } } })).toEqual([]);
    expect(validateOperationArguments(dynamic, { maybe: "value", metadata: {} })).toEqual([]);
  });

  it("rejects undeclared fields when additionalProperties is false", () => {
    const closed: JsonSchema = {
      type: "object",
      additionalProperties: false,
      properties: {
        declared: { type: "string" },
        nested: {
          type: "object",
          additionalProperties: false,
          properties: { known: { type: "integer" } },
        },
      },
    };

    expect(validateOperationArguments(closed, {
      declared: "value",
      nested: { known: 1, extra: true },
      unexpected: "value",
    })).toEqual([
      "nested.extra is not declared by the tool schema.",
      "unexpected is not declared by the tool schema.",
    ]);
    expect(validateOperationArguments(closed, { declared: "value", nested: { known: 1 } })).toEqual([]);
  });

  it("masks referenced and nullable writeOnly strings without exposing their values as text", () => {
    const secureSchema: JsonSchema = {
      $defs: { credential: { type: "string", writeOnly: true } },
      type: "object",
      required: ["cookie", "optional_cookie", "body"],
      properties: {
        cookie: { $ref: "#/$defs/credential" },
        optional_cookie: { anyOf: [{ $ref: "#/$defs/credential" }, { type: "null" }] },
        body: {
          type: "object",
          required: ["credential_imports"],
          properties: {
            credential_imports: {
              type: "array",
              items: {
                type: "object",
                required: ["value"],
                properties: { value: { $ref: "#/$defs/credential" } },
              },
            },
          },
        },
      },
    };
    let latest: Record<string, unknown> = {
      cookie: "",
      optional_cookie: null,
      body: { credential_imports: [{ value: "" }] },
    };
    function Harness() {
      const [value, setValue] = useState(latest);
      return <OperationSchemaForm root={secureSchema} value={value} onChange={(next) => {
        latest = next;
        setValue(next);
      }} />;
    }
    const rendered = render(<Harness />);

    const cookie = screen.getByLabelText("cookie") as HTMLInputElement;
    const nested = screen.getByLabelText("value") as HTMLInputElement;
    expect(cookie.type).toBe("password");
    expect(cookie.autocomplete).toBe("off");
    expect(nested.type).toBe("password");
    expect(nested.autocomplete).toBe("off");
    expect(screen.getAllByText(/never stored in chat or proposals/).length).toBeGreaterThan(0);

    fireEvent.change(cookie, { target: { value: "raw-session-cookie" } });
    expect(latest.cookie).toBe("raw-session-cookie");
    expect(rendered.container.textContent).not.toContain("raw-session-cookie");

    fireEvent.click(screen.getByRole("checkbox", { name: "null" }));
    const optional = screen.getByLabelText("optional cookie") as HTMLInputElement;
    expect(optional.type).toBe("password");
    expect(optional.autocomplete).toBe("off");
  });

  it("applies schema argument examples through the ordinary controlled value", () => {
    const exampleSchema: JsonSchema = {
      type: "object",
      required: ["query"],
      properties: { query: { type: "string", examples: ["incident limit", "host baseline"] } },
    };
    const onChange = vi.fn();
    function Harness() {
      const [value, setValue] = useState<Record<string, unknown>>({ query: "" });
      return <OperationSchemaForm root={exampleSchema} value={value} onChange={(next) => {
        onChange(next);
        setValue(next);
      }} />;
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Use schema example 1" }));
    expect((screen.getByLabelText("query") as HTMLInputElement).value).toBe("incident limit");
    expect(onChange).toHaveBeenLastCalledWith({ query: "incident limit" });
  });
});
