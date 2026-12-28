// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchFieldOptions } from "./mutations";

afterEach(() => {
  vi.unstubAllGlobals();
});

function respond(data: unknown): void {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data, error: null, meta: {} })));
}

describe("fetchFieldOptions response validation", () => {
  it("maps valid rows from a supported list envelope", async () => {
    respond({ items: [{ id: "ws-1", name: "Research" }] });
    await expect(fetchFieldOptions({ endpoint: "/vr/workspaces" })).resolves.toEqual([
      { value: "ws-1", label: "Research" },
    ]);
  });

  it("returns no options only when no endpoint was requested", async () => {
    await expect(fetchFieldOptions({})).resolves.toEqual([]);
  });

  it("rejects an object that has no list array instead of returning false empty options", async () => {
    respond({ unexpected: true });
    await expect(fetchFieldOptions({ endpoint: "/vr/workspaces" }))
      .rejects.toThrow("GET /vr/workspaces: expected a list array.");
  });

  it("rejects malformed rows instead of silently dropping them", async () => {
    respond({ items: [{ id: "ws-1", name: "Research" }, null] });
    await expect(fetchFieldOptions({ endpoint: "/vr/workspaces" }))
      .rejects.toThrow("GET /vr/workspaces[1]: expected a JSON object.");
  });
});
