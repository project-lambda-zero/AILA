// @vitest-environment jsdom
/** VR registry drill-downs keep direct investigation launches on the X-Ray
 * overview while forwarding an explicitly selected result-domain section. */

import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { Investigation } from "../../api/types";
import type { ModulePageProps } from "../contract";
import { PAGE_REGISTRY } from "./registry";

const INVESTIGATION: Investigation = {
  id: "inv-1",
  title: "CVE investigation",
  target_id: "tgt-1",
  status: "running",
  kind: "research",
};

const noop = (): void => undefined;

type DetailElement = ReactElement<{
  onOpenXray: (inv: Investigation, section?: string) => void;
}>;

type DataPageElement = ReactElement<{
  detailBody: (row: Record<string, unknown>) => DetailElement;
}>;

function registryOpener(key: "vr:targets" | "vr:workspaces") {
  const onOpenPage = vi.fn();
  const props: ModulePageProps = {
    windowId: key,
    title: key,
    isFullscreen: false,
    onBack: noop,
    onMinimize: noop,
    onToggleFullscreen: noop,
    section: null,
    onNavigate: noop,
    onOpenPage,
  };
  const entry = PAGE_REGISTRY[key];
  if (!entry) throw new Error(`${key} is not registered`);
  const page = entry.render(props);
  const dataPage = page.props.children as DataPageElement;
  const detail = dataPage.props.detailBody({ id: "tgt-1" });
  return { onOpenPage, onOpenXray: detail.props.onOpenXray };
}

describe.each(["vr:targets", "vr:workspaces"] as const)("%s X-Ray navigation", (key) => {
  it("forwards a selected section and retains the direct-list overview default", () => {
    const { onOpenPage, onOpenXray } = registryOpener(key);

    onOpenXray(INVESTIGATION, "graphs");
    expect(onOpenPage).toHaveBeenLastCalledWith("vr", "xray:graphs", "x-ray", "inv-1");

    onOpenXray(INVESTIGATION);
    expect(onOpenPage).toHaveBeenLastCalledWith("vr", "xray:overview", "x-ray", "inv-1");
    expect(onOpenPage).toHaveBeenCalledTimes(2);
  });
});
