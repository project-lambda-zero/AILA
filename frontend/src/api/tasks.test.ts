import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearTeamScope,
  configureApi,
  setTeamScope,
  syncTeamScopeIdentity,
} from "./client";
import { downloadTaskArtifact } from "./tasks";

const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

afterEach(() => {
  configureApi({ getToken: () => null, renewSession: async () => null });
  clearTeamScope();
  syncTeamScopeIdentity(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalCreateObjectURL) Object.defineProperty(URL, "createObjectURL", originalCreateObjectURL);
  else Reflect.deleteProperty(URL, "createObjectURL");
  if (originalRevokeObjectURL) Object.defineProperty(URL, "revokeObjectURL", originalRevokeObjectURL);
  else Reflect.deleteProperty(URL, "revokeObjectURL");
});

describe("downloadTaskArtifact authorized binary transport", () => {
  it("renews a 401, retains team scope, and preserves the binary filename", async () => {
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:task-artifact") });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    const downloads: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
    let token = "old-token";
    configureApi({
      getToken: () => token,
      renewSession: async () => {
        token = "renewed-token";
        return token;
      },
    });
    syncTeamScopeIdentity({ id: "admin-1", role: "admin", team_id: null });
    setTeamScope("team-1");
    const calls: Headers[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push(headers);
      if (calls.length === 1) return Response.json({ detail: "expired" }, { status: 401 });
      return new Response(new Uint8Array([37, 80, 68, 70]), {
        status: 200,
        headers: {
          "content-type": "application/pdf",
          "content-disposition": 'attachment; filename="report.pdf"',
        },
      });
    }));

    await downloadTaskArtifact("task-1", "fallback.bin");

    expect(calls).toHaveLength(2);
    expect(calls[0]?.get("authorization")).toBe("Bearer old-token");
    expect(calls[1]?.get("authorization")).toBe("Bearer renewed-token");
    for (const headers of calls) expect(headers.get("x-aila-team-id")).toBe("team-1");
    expect(click).toHaveBeenCalledOnce();
    expect(downloads).toEqual(["report.pdf"]);
    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ size: 4, type: "application/pdf" }));
  });

  it("does not expose a failed artifact response body", async () => {
    configureApi({ getToken: () => "token", renewSession: async () => null });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("synthetic-private-canary", { status: 503 })));

    await expect(downloadTaskArtifact("task-1", "fallback.bin")).rejects.toMatchObject({
      status: 503,
      message: "The service could not complete the request (HTTP 503).",
      trusted: true,
    });
  });
});
