import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

function source(name: string): string {
  return readFileSync(new URL(name, import.meta.url), "utf8");
}

describe("generic chat dispatch boundary", () => {
  it("contains no module API dispatch or obsolete proposal kinds", () => {
    const consoleSource = source("./ChatConsole.tsx");
    const sessionSource = source("../api/sessions.ts");
    const widgetSource = source("./widgets/DanteActionsWidget.tsx");
    for (const text of [consoleSource, sessionSource, widgetSource]) {
      expect(text).not.toMatch(/open_wizard|enqueue_scan|create_tag|delete_tag|steer_investigation/);
      expect(text).not.toMatch(/\.\.\/api\/(systems|vulnerability|malware|forensics|vr)/);
      expect(text).not.toMatch(/actedMessageIds|setActedMessageIds/);
    }
    expect(consoleSource).toContain("OperationCatalog");
    expect(consoleSource).toContain("OperationActionDialog");
    expect(consoleSource).not.toMatch(/switch\s*\(\s*action\.kind/);
  });

  it("keeps only the active session in shared chat state", () => {
    const store = source("./chatSessionStore.ts");
    expect(store).toContain("sessionId");
    expect(store).not.toContain("localStorage");
    expect(store).not.toContain("actedMessageIds");
    expect(store).not.toContain("acted:");
  });
});
