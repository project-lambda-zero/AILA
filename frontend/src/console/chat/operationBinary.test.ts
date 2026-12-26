// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import {
  binaryFilesMatchPlaceholders,
  materializeOperationBinaries,
  operationBinaryPlaceholders,
  serializeOperationBinaries,
} from "./operationBinary";

describe("operation binary placeholders", () => {
  it("serializes nested Files without losing their names, sizes, media types, or array positions", () => {
    const first = new File(["a"], "a.txt", { type: "text/plain" });
    const second = new File(["bb"], "b.bin", { type: "application/octet-stream" });
    const { arguments: serialized, files } = serializeOperationBinaries({
      path: { id: 7 },
      body: { first, attachments: [second], enabled: true, optional: null },
    });

    expect(serialized).toEqual({
      path: { id: 7 },
      body: {
        first: { __aila_binary__: { name: "a.txt", size: 1, media_type: "text/plain" } },
        attachments: [{ __aila_binary__: { name: "b.bin", size: 2, media_type: "application/octet-stream" } }],
        enabled: true,
        optional: null,
      },
    });
    expect(files).toEqual({ "/body/first": first, "/body/attachments/0": second });
    expect(operationBinaryPlaceholders(serialized).map((entry) => entry.path)).toEqual([
      "/body/first",
      "/body/attachments/0",
    ]);
    expect(binaryFilesMatchPlaceholders(serialized, files)).toBe(true);

    const materialized = materializeOperationBinaries(serialized, files);
    expect(materialized).toEqual({
      path: { id: 7 },
      body: { first, attachments: [second], enabled: true, optional: null },
    });
    expect(JSON.stringify(serialized)).not.toContain("[object File]");
  });

  it("requires every file and rejects metadata changes before delivery", () => {
    const file = new File(["a"], "a.txt", { type: "text/plain" });
    const { arguments: serialized } = serializeOperationBinaries({ body: { file } });
    expect(() => materializeOperationBinaries(serialized, {})).toThrow(/fresh proposal/);
    expect(() => materializeOperationBinaries(serialized, {
      "/body/file": new File(["a"], "other.txt", { type: "text/plain" }),
    })).toThrow(/fresh proposal/);
    expect(binaryFilesMatchPlaceholders(serialized, {})).toBe(false);
  });
});
