import { describe, expect, it } from "vitest";

import {
  parseSystemsCSV,
  SYSTEMS_CSV_MAX_BYTES,
  SYSTEMS_CSV_MAX_ROWS,
  validateSystemsCSVFile,
} from "./csv";

describe("systems CSV input bounds", () => {
  it("accepts 500 rows and rejects the 501st without submitting a truncated batch", () => {
    const atLimitText = "name,host\n" + Array.from(
      { length: SYSTEMS_CSV_MAX_ROWS },
      (_, index) => `edge-${index},192.0.2.${index + 1}`,
    ).join("\n");

    const atLimit = parseSystemsCSV(atLimitText);
    expect(atLimit.issues).toEqual([]);
    expect(atLimit.request.systems).toHaveLength(SYSTEMS_CSV_MAX_ROWS);

    const overLimit = parseSystemsCSV(`${atLimitText}\nedge-500,192.0.2.250`);
    expect(overLimit.request.systems).toHaveLength(SYSTEMS_CSV_MAX_ROWS);
    expect(overLimit.issues).toEqual([{
      line: SYSTEMS_CSV_MAX_ROWS + 2,
      reason: "The CSV exceeds the 500-row limit.",
    }]);
  });

  it("enforces the 8 MiB file ceiling and CSV file selection", () => {
    expect(validateSystemsCSVFile({ name: "fleet.csv", size: SYSTEMS_CSV_MAX_BYTES })).toBeNull();
    expect(validateSystemsCSVFile({ name: "fleet.csv", size: SYSTEMS_CSV_MAX_BYTES + 1 })).toContain("8 MiB");
    expect(validateSystemsCSVFile({ name: "fleet.txt", size: 100 })).toContain(".csv");
    expect(validateSystemsCSVFile({ name: "fleet.csv", size: 0 })).toContain("empty");
  });

  it("blocks invalid rows with line-specific messages that omit submitted values", () => {
    const result = parseSystemsCSV("name,host,port,role\nsecret-name,192.0.2.10,not-a-port,role\n");

    expect(result.request.systems).toEqual([]);
    expect(result.issues).toEqual([{ line: 2, reason: "port must be an integer from 1 to 65535" }]);
    expect(result.issues[0].reason).not.toContain("secret-name");
  });
});
