import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

function source(name: string): string {
  return readFileSync(new URL(name, import.meta.url), "utf8");
}

describe("generic focused chat dispatch boundary", () => {
  it("keeps governed operations and branch steering without layout directives", () => {
    const chat = source("./workstreams/WorkstreamChat.tsx");
    const sessions = source("../api/sessions.ts");
    expect(chat).toContain("OperationCatalog");
    expect(chat).toContain("OperationActionDialog");
    expect(chat).toContain("branchId");
    expect(chat).not.toMatch(/layout_context|layout_actions|applyLayoutActions|splitPane/);
    expect(sessions).not.toMatch(/LayoutContext|LayoutAction|layout_context|layout_actions/);
    expect(chat).not.toMatch(/switch\s*\(\s*action\.kind/);
  });
});
