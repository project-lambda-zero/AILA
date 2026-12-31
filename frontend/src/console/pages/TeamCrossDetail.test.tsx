// @vitest-environment jsdom
/** Team roster management uses the live admin endpoints and refreshes every
 * member-count projection after a successful mutation. Synthetic data only. */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminUser, TeamMember } from "../../api/admin";
import { formatApiDate } from "../../api/dates";
import { TeamCrossDetail } from "./TeamCrossDetail";

const TEAM_ID = "11111111-1111-4111-8111-111111111111";
const TEAM_PATH = `/admin/teams/${TEAM_ID}`;
const COUNT_KEYS = [
  ["datapage", "/admin/teams", 1, "page"],
  ["datapage", "/admin/teams/cross-view", 1, "page"],
  ["admin", "teams", "cross-view"],
] as const;

interface RecordedRequest {
  method: string;
  pathname: string;
  search: string;
  body: BodyInit | null;
}

interface Failure {
  status: number;
  detail: string;
}

let queryClient: QueryClient;
let requests: RecordedRequest[];
let members: TeamMember[];
let users: AdminUser[];
let addFailure: Failure | null;
let removeFailure: Failure | null;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function teamDetail(): { data: unknown } {
  return {
    data: {
      team: {
        id: TEAM_ID,
        name: "Red Team",
        description: "Adversary emulation",
        created_at: "2026-01-01 00:00:00",
        updated_at: "2026-01-01T00:00:00Z",
        member_count: members.length,
      },
      members,
    },
  };
}

function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(raw);
  const method = init?.method ?? "GET";
  const body = init?.body ?? null;
  requests.push({ method, pathname: url.pathname, search: url.search, body });

  if (url.pathname === TEAM_PATH && method === "GET") return Promise.resolve(jsonResponse(teamDetail()));
  if (url.pathname === "/users" && method === "GET") {
    return Promise.resolve(jsonResponse({ data: users, meta: { total: users.length, offset: 0, limit: 250 } }));
  }
  if (url.pathname === `${TEAM_PATH}/members` && method === "POST") {
    if (addFailure) return Promise.resolve(jsonResponse({ detail: addFailure.detail }, addFailure.status));
    const payload = JSON.parse(String(body)) as { user_id: string; role: TeamMember["role"] };
    const user = users.find((candidate) => candidate.id === payload.user_id);
    if (!user) return Promise.resolve(jsonResponse({ detail: "User not found" }, 404));
    const member: TeamMember = {
      id: `membership-${user.id}`,
      user_id: user.id,
      username: user.username,
      email: user.email,
      role: payload.role,
      created_at: "2026-02-01T00:00:00Z",
    };
    members = [...members, member];
    return Promise.resolve(jsonResponse({ data: member }, 201));
  }
  if (url.pathname.startsWith(`${TEAM_PATH}/members/`) && method === "DELETE") {
    if (removeFailure) return Promise.resolve(jsonResponse({ detail: removeFailure.detail }, removeFailure.status));
    const userId = decodeURIComponent(url.pathname.slice(`${TEAM_PATH}/members/`.length));
    members = members.filter((member) => member.user_id !== userId);
    return Promise.resolve(jsonResponse({ data: { removed: userId, team_id: TEAM_ID } }));
  }
  return Promise.resolve(jsonResponse({ detail: `Unexpected ${method} ${url.pathname}` }, 500));
}

async function renderDetail(): Promise<void> {
  vi.stubGlobal("fetch", fakeFetch);
  render(
    <QueryClientProvider client={queryClient}>
      <TeamCrossDetail row={{ team_id: TEAM_ID }} />
    </QueryClientProvider>,
  );
  await screen.findByText("members (1)");
  await waitFor(() => {
    expect(requests.some((request) => request.pathname === "/users" && request.search === "?limit=250")).toBe(true);
  });
  requests = [];
}

function seedCountQueries(): void {
  for (const key of COUNT_KEYS) queryClient.setQueryData(key, []);
}

function expectCountInvalidation(expected: boolean): void {
  for (const key of COUNT_KEYS) expect(queryClient.getQueryState(key)?.isInvalidated).toBe(expected);
}

async function chooseBob(user: UserEvent): Promise<void> {
  await user.click(screen.getByRole("combobox", { name: "user to add" }));
  await user.click(await screen.findByRole("option", { name: /bob/ }));
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  requests = [];
  addFailure = null;
  removeFailure = null;
  members = [{
    id: "membership-alice",
    user_id: "user-alice",
    username: "alice",
    email: "alice@example.test",
    role: "operator",
    created_at: "2026-01-01T00:00:00Z",
  }];
  users = [
    {
      id: "user-alice",
      username: "alice",
      email: "alice@example.test",
      role: "operator",
      team_id: TEAM_ID,
      team_name: "Red Team",
      is_active: true,
    },
    {
      id: "user-bob",
      username: "bob",
      email: "bob@example.test",
      role: "reader",
      team_id: null,
      team_name: null,
      is_active: true,
    },
    {
      id: "user-disabled",
      username: "disabled",
      email: null,
      role: "reader",
      team_id: null,
      team_name: null,
      is_active: false,
    },
  ];
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("TeamCrossDetail membership management", () => {
  it("renders timezone-less API datetimes as the same UTC instant", async () => {
    await renderDetail();

    const timestamp = document.querySelector('time[datetime="2026-01-01T00:00:00.000Z"]');
    expect(timestamp).not.toBeNull();
    expect(timestamp?.getAttribute("title")).toBe("2026-01-01T00:00:00.000Z");
    expect(timestamp?.textContent).toBe(formatApiDate("2026-01-01T00:00:00Z", "long"));
  });

  it("adds an eligible user with the selected role and refreshes roster and counts", async () => {
    const user = userEvent.setup();
    await renderDetail();
    seedCountQueries();

    await user.click(screen.getByRole("combobox", { name: "user to add" }));
    expect(await screen.findByRole("option", { name: /bob/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /alice/ })).toBeNull();
    expect(screen.queryByRole("option", { name: /disabled/ })).toBeNull();
    await user.click(screen.getByRole("option", { name: /bob/ }));
    await user.click(screen.getByRole("combobox", { name: "membership role" }));
    await user.click(await screen.findByRole("option", { name: "reader" }));
    await user.click(screen.getByRole("button", { name: "add member" }));

    await screen.findByText("members (2)");
    expect(screen.getByText("bob")).toBeTruthy();
    const post = requests.find((request) => request.method === "POST");
    expect(post?.pathname).toBe(`${TEAM_PATH}/members`);
    expect(JSON.parse(String(post?.body))).toEqual({ user_id: "user-bob", role: "reader" });
    await waitFor(() => {
      expect(queryClient.getQueryState(["admin-team-detail", TEAM_ID])?.isInvalidated).toBe(false);
    });
    expectCountInvalidation(true);
  });

  it("shows the backend add rejection without raw JSON or count invalidation", async () => {
    const user = userEvent.setup();
    addFailure = { status: 409, detail: "User already a member of this team" };
    await renderDetail();
    seedCountQueries();
    await chooseBob(user);

    await user.click(screen.getByRole("button", { name: "add member" }));

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("could not add member")).toBeTruthy();
    expect(within(alert).getByText("User already a member of this team")).toBeTruthy();
    expect(alert.textContent).not.toContain('{"detail"');
    expect(screen.getByText("members (1)")).toBeTruthy();
    expect(requests.map((request) => request.method)).toEqual(["POST"]);
    expectCountInvalidation(false);
  });

  it("requires confirmation before removal and refreshes roster and counts", async () => {
    const user = userEvent.setup();
    await renderDetail();
    seedCountQueries();

    await user.click(screen.getByRole("button", { name: "remove alice" }));
    const confirmation = screen.getByRole("alertdialog");
    expect(confirmation.textContent).toContain("Remove alice from Red Team?");
    expect(confirmation.textContent).toContain("The user account remains unchanged.");
    await user.click(within(confirmation).getByRole("button", { name: "cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(requests).toEqual([]);

    await user.click(screen.getByRole("button", { name: "remove alice" }));
    await user.click(screen.getByRole("button", { name: "remove member" }));

    await screen.findByText("no members on this team");
    expect(screen.getByText("members (0)")).toBeTruthy();
    expect(requests).toEqual([
      {
        method: "DELETE",
        pathname: `${TEAM_PATH}/members/user-alice`,
        search: "",
        body: null,
      },
      {
        method: "GET",
        pathname: TEAM_PATH,
        search: "",
        body: null,
      },
    ]);
    expectCountInvalidation(true);
  });

  it("shows the backend remove rejection and preserves the roster", async () => {
    const user = userEvent.setup();
    removeFailure = { status: 404, detail: "Membership not found" };
    await renderDetail();
    seedCountQueries();

    await user.click(screen.getByRole("button", { name: "remove alice" }));
    await user.click(screen.getByRole("button", { name: "remove member" }));

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("could not remove member")).toBeTruthy();
    expect(within(alert).getByText("Membership not found")).toBeTruthy();
    expect(alert.textContent).not.toContain('{"detail"');
    expect(screen.getByText("alice")).toBeTruthy();
    expect(screen.getByText("members (1)")).toBeTruthy();
    expect(requests.map((request) => request.method)).toEqual(["DELETE"]);
    expectCountInvalidation(false);
  });
});
