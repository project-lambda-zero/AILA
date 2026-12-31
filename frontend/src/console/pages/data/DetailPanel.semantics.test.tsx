// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DetailPanel } from "./DetailPanel";

const noop = () => undefined;

afterEach(cleanup);

describe("DetailPanel semantics", () => {
  it("uses description-list terms and values and distinguishes field/value links", () => {
    const onOpenPage = vi.fn();
    const { container } = render(
      <DetailPanel
        row={{ id: "record-1", investigation_id: "inv-42", finding_id: "finding-7" }}
        detail={{
          detailLinks: {
            investigation_id: { module: "vr", section: "investigations", label: "investigation" },
            finding_id: { module: "vr", section: "findings", label: "finding" },
          },
        }}
        rowActions={[]} onAction={noop} actionPending={false} canEdit={false} onEdit={noop}
        canDelete={false} onDelete={noop} onOpenViewer={noop} onOpenPage={onOpenPage} onClose={noop}
        containerRef={{ current: null }}
      />,
    );
    const list = container.querySelector("dl.detail-grid");
    expect(list).not.toBeNull();
    expect(Array.from(list?.querySelectorAll(":scope > dt") ?? [], (term) => term.textContent)).toEqual(["ID", "Investigation ID", "Finding ID"]);
    expect(list?.querySelectorAll(":scope > dd")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Open Investigation ID: inv-42" }));
    expect(onOpenPage).toHaveBeenCalledWith("vr", "investigations", "investigation", "inv-42");
    expect(screen.getByRole("button", { name: "Open Finding ID: finding-7" })).toBeTruthy();
  });
});
