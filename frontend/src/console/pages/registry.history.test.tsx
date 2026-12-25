// @vitest-environment jsdom
/** Finding history drill-downs stay on their existing configured pages and
 * receive the selected row without replacing the page's configured actions. */

import { Suspense } from "react";
import type { ReactElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ModulePageProps } from "../contract";
import { PAGE_REGISTRY } from "./registry";

vi.mock("./FindingWorkflowDetail", () => ({
  FindingWorkflowDetail: ({ row }: { row: Record<string, unknown> }) => (
    <div>finding workflow for {String(row.id)}</div>
  ),
}));

type HistoryPageKey = "vr:findings" | "malware:findings";
type DataPageElement = ReactElement<{
  configKey: HistoryPageKey;
  detailBody: (row: Record<string, unknown>) => ReactElement;
}>;

const noop = (): void => undefined;

function detailFor(key: HistoryPageKey, row: Record<string, unknown>): ReactElement {
  const props: ModulePageProps = {
    windowId: key,
    title: key,
    isFullscreen: false,
    onBack: noop,
    onMinimize: noop,
    onToggleFullscreen: noop,
    section: null,
    onNavigate: noop,
  };
  const entry = PAGE_REGISTRY[key];
  if (!entry) throw new Error(`${key} is not registered`);
  const page = entry.render(props);
  const dataPage = page.props.children as DataPageElement;
  expect(dataPage.props.configKey).toBe(key);
  return dataPage.props.detailBody(row);
}

describe.each([
  ["vr:findings", { id: 41 }, "finding workflow for 41"],
  ["malware:findings", { id: "finding-7" }, "finding workflow for finding-7"],
] as const)("%s history detail", (key, row, expected) => {
  it("renders the selected row in its lazy history body", async () => {
    render(<Suspense fallback={null}>{detailFor(key, row)}</Suspense>);

    expect(await screen.findByText(expected)).toBeTruthy();
  });
});
