// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { MODULES } from "../nav";
import { PAGE_CONFIGS } from "./configs";
import { RowTable } from "./data/RowTable";
import type { DataRow, PageColumn } from "./data/types";
import { resolvePage } from "./registry";

afterEach(cleanup);

const noop = (): void => undefined;

function renderConfiguredColumn(column: PageColumn, row: DataRow) {
  return render(
    <RowTable
      rows={[row]}
      columns={[column]}
      numericFields={new Set()}
      idField="id"
      sel={null}
      setSel={noop}
      selected={new Set()}
      toggleRow={noop}
      toggleAll={noop}
      bulkEnabled={false}
    />,
  );
}

describe("semantic page configuration", () => {
  const timeCases = [
    { configKey: "admin:api-keys", field: "revoked_at" },
    { configKey: "admin:dead-letter", field: "dead_lettered_at" },
    { configKey: "admin:llm-log", field: "timestamp" },
    { configKey: "admin:sessions", field: "expires_at" },
    { configKey: "vr:cves", field: "published_at" },
    { configKey: "vulnerability:cves", field: "published_at" },
  ] as const;

  it.each(timeCases)("renders $configKey $field as readable UTC in the grid", ({ configKey, field }) => {
    const column = PAGE_CONFIGS[configKey].columns.find((candidate) => candidate.field === field);
    if (!column) throw new Error(`Expected the configured ${field} column`);

    const { container } = renderConfiguredColumn(column, { id: "row-1", [field]: "2026-01-02T03:04:05Z" });

    expect(column.kind).toBe("time");
    expect(container.querySelector("td")?.textContent).toBe("02 Jan 2026, 03:04:05 UTC");
  });

  it("renders precise sub-cent spend in the admin LLM grid", () => {
    const column = PAGE_CONFIGS["admin:llm-log"].columns.find((candidate) => candidate.field === "cost_usd");
    if (!column) throw new Error("Expected the configured LLM cost column");

    const { container } = renderConfiguredColumn(column, { id: "call-1", cost_usd: 0.00000123 });

    expect(column.kind).toBe("cost");
    expect(container.querySelector("td")?.textContent).toBe("$0.00000123");
  });
});

describe("admin actor readability and column priority", () => {
  it("shows display names instead of raw actor ids and humanizes audit actions", () => {
    const apiKeys = PAGE_CONFIGS["admin:api-keys"];
    expect(apiKeys.columns).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "created_by_name", priority: "low" }),
      expect.objectContaining({ field: "created_at", priority: "low" }),
    ]));
    expect(apiKeys.columns.some((column) => column.field === "created_by")).toBe(false);
    expect(apiKeys.columns.find((column) => column.field === "revoked_at")?.priority).toBeUndefined();

    const audit = PAGE_CONFIGS["admin:audit-logs"];
    expect(audit.columns).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "user_name" }),
      expect.objectContaining({ field: "run_id", priority: "low" }),
    ]));
    expect(audit.columns.some((column) => column.field === "user_id")).toBe(false);
    const action = audit.columns.find((column) => column.field === "action");
    expect(action?.render?.("create_api_key", {})).toBe("create api key");
  });

  it("marks secondary admin timestamps and session ids as low priority", () => {
    const expectedLow = {
      "admin:users": ["last_login_at", "created_at"],
      "admin:teams": ["created_at", "updated_at"],
      "admin:sessions": ["id", "created_at"],
      "admin:config": ["updated_at"],
    } as const;
    for (const [key, fields] of Object.entries(expectedLow)) {
      const config = PAGE_CONFIGS[key as keyof typeof PAGE_CONFIGS];
      const columns: PageColumn[] = config.columns;
      for (const field of fields) {
        expect(columns.find((column) => column.field === field)?.priority).toBe("low");
      }
    }
    expect(PAGE_CONFIGS["admin:sessions"].columns.find((column) => column.field === "expires_at")?.priority).toBeUndefined();
    expect(PAGE_CONFIGS["admin:sessions"].columns.find((column) => column.field === "username")?.priority).toBeUndefined();
  });
});

describe("numeric page configuration", () => {
  it("renders CVSS through the real findings config as a number, not a severity badge", () => {
    const column: PageColumn | undefined = PAGE_CONFIGS["vr:findings"].columns.find((candidate) => candidate.field === "cvss_score");
    if (!column) throw new Error("Expected the configured CVSS column");

    const { container } = renderConfiguredColumn(column, { id: "finding-1", cvss_score: 9.8 });
    const cell = container.querySelector("td");

    expect(column.numeric).toBe(true);
    expect(column.kind).toBeUndefined();
    expect(cell?.textContent).toBe("9.8");
    expect(cell?.getAttribute("data-numeric")).toBe("true");
    expect(container.querySelector(".status-badge")).toBeNull();
  });

  it("marks the computed linked-finding count as numeric without changing its sort key", () => {
    const column = PAGE_CONFIGS["vr:investigations"].columns.find((candidate) => candidate.field === "linked_finding_ids");
    if (!column) throw new Error("Expected the configured linked-finding column");
    const row = { id: "investigation-1", linked_finding_ids: ["finding-1", "finding-2"] };

    const { container } = renderConfiguredColumn(column, row);

    expect(container.querySelector("td")?.textContent).toBe("2");
    expect(container.querySelector("td")?.getAttribute("data-numeric")).toBe("true");
    expect(column.sortValue?.(row)).toBe(2);
  });
});

describe("global VR fuzz proposal queue", () => {
  const config = PAGE_CONFIGS["vr:fuzz-proposals"];

  it("resolves the page exposed by VR navigation", () => {
    const vr = MODULES.find((module) => module.id === "vr");

    expect(vr?.pages).toContainEqual({ id: "fuzz-proposals", label: "fuzz proposals", href: null });
    expect(resolvePage("vr:fuzz-proposals")?.title).toBe("vr \u00b7 fuzz proposals");
  });

  it("uses the global endpoint with offset pagination and truthful server filters", () => {
    expect(config.endpoint).toBe("/vr/fuzz/proposals");
    expect(config.pagination).toBe(true);
    expect(config.paginationParams).toBe("offset");
    expect(config.columns.map((column) => column.field)).toEqual([
      "profile",
      "confidence",
      "status",
      "suggested_engine_id",
      "suggested_strategy_id",
      "suggested_duration_hours",
      "target_id",
      "investigation_id",
      "created_at",
    ]);
    expect(config.columns.find((column) => column.field === "suggested_duration_hours")?.numeric).toBe(true);
    expect(config.filters).toEqual([
      { name: "status", label: "status", type: "select", server: true, options: [
        { value: "pending", label: "pending" },
        { value: "accepted", label: "accepted" },
        { value: "rejected", label: "rejected" },
        { value: "superseded", label: "superseded" },
      ] },
      { name: "investigation_id", label: "investigation", type: "select", server: true, optionsFrom: "/vr/investigations", optionsValueField: "id", optionsLabelField: "title" },
      { name: "target_id", label: "target", type: "select", server: true, optionsFrom: "/vr/targets", optionsValueField: "id", optionsLabelField: "display_name" },
    ]);
  });

  it("renders proposal status, target identifiers, and creation time semantically", () => {
    const status = config.columns.find((column) => column.field === "status");
    const target = config.columns.find((column) => column.field === "target_id");
    const created = config.columns.find((column) => column.field === "created_at");
    if (!status || !target || !created) throw new Error("Expected semantic proposal columns");

    const statusView = renderConfiguredColumn(status, { id: "proposal-1", status: "pending" });
    expect(status.kind).toBe("status");
    expect(statusView.container.querySelector("td")?.textContent).toBe("pending");
    expect(statusView.container.querySelector("td svg")).not.toBeNull();

    const targetId = "123e4567-e89b-42d3-a456-426614174000";
    const targetView = renderConfiguredColumn(target, { id: "proposal-1", target_id: targetId });
    expect(target.kind).toBe("identifier");
    expect(targetView.container.querySelector("td")?.textContent).toBe("123e4567\u2026");
    expect(targetView.container.querySelector("td span")?.getAttribute("title")).toBe(targetId);

    const createdView = renderConfiguredColumn(created, { id: "proposal-1", created_at: "2026-01-02T03:04:05Z" });
    expect(created.kind).toBe("time");
    expect(createdView.container.querySelector("td")?.textContent).toBe("02 Jan 2026, 03:04:05 UTC");
  });
});
