// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Investigation, Message, VrFinding } from "../../../../api/types";
import { PocPanelBody } from "./DraftPoc";
import { findPocMessage } from "./derive";

const mocks = vi.hoisted(() => ({
  finding: undefined as unknown,
  mutate: vi.fn(),
}));

vi.mock("../../../../api/hooks", () => ({
  useVrFinding: () => ({ data: mocks.finding, isSuccess: true, dataUpdatedAt: 0 }),
  useDraftPoc: () => ({ mutate: mocks.mutate, isPending: false }),
}));

vi.mock("../LazyCode", () => ({
  LazyCodeBlock: ({ code }: { code: string }) => <pre data-testid="poc-code">{code}</pre>,
}));

function investigation(linkedFindingIds: string[] = []): Investigation {
  return { id: "inv-1", title: "Parser investigation", linked_finding_ids: linkedFindingIds };
}

function message(payloadKind: string, payload: Record<string, unknown>): Message {
  return {
    id: `message-${payloadKind}`,
    investigation_id: "inv-1",
    sender_kind: "agent",
    payload_kind: payloadKind,
    payload,
  };
}

function finding(poc: VrFinding["poc"], pocSkipReason: string | null = null): VrFinding {
  return {
    id: "finding-1",
    root_cause: "Unchecked length",
    vulnerable_function: "parse",
    poc,
    poc_skip_reason: pocSkipReason,
  };
}

beforeEach(() => {
  mocks.finding = undefined;
  mocks.mutate.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(URL, "createObjectURL");
  Reflect.deleteProperty(URL, "revokeObjectURL");
});

describe("X-Ray proof of concept", () => {
  it("renders exact stored multiline code in preference to transcript code", () => {
    const stored = "import requests\n\nresponse = requests.get('http://target/')\nprint(response.status_code)\n";
    mocks.finding = finding({
      code: stored,
      language: "python",
      crashes_vulnerable: 1,
      crashes_patched: 0,
      asan_report: "",
      exit_code: 1,
    });
    const transcript = message("outcome_pending", { poc_code: "print('transcript must not win')" });

    render(<PocPanelBody inv={investigation(["finding-1"])} pocMsg={transcript} />);

    expect(screen.getByTestId("poc-code").textContent).toBe(stored);
  });

  it("renders exact multiline code from an outcome with no linked finding", () => {
    const outcomeCode = "import socket\n\nwith socket.create_connection(('target', 80)) as sock:\n    sock.sendall(b'GET / HTTP/1.1\\r\\n\\r\\n')\n";
    const outcome = message("outcome_pending", { script_content: outcomeCode });
    const pocMsg = findPocMessage([outcome]);

    expect(pocMsg).toBe(outcome);
    render(<PocPanelBody inv={investigation()} pocMsg={pocMsg} />);

    expect(screen.getByTestId("poc-code").textContent).toBe(outcomeCode);
  });

  it("renders a valid one-line HTTP PoC from a transcript", () => {
    const http = "POST /login?next=%2Fadmin HTTP/1.1";
    const transcript = message("tool_call", { code: http });
    const pocMsg = findPocMessage([transcript]);

    expect(pocMsg).toBe(transcript);
    render(<PocPanelBody inv={investigation()} pocMsg={pocMsg} />);

    expect(screen.getByTestId("poc-code").textContent).toBe(http);
  });

  it("does not require multiline source for an explicitly identified poc_code", () => {
    const oneLine = "curl -fsS http://target/reset -X POST";
    const outcome = message("outcome_pending", { poc_code: oneLine });
    const pocMsg = findPocMessage([outcome]);

    expect(pocMsg).toBe(outcome);
    render(<PocPanelBody inv={investigation()} pocMsg={pocMsg} />);

    expect(screen.getByTestId("poc-code").textContent).toBe(oneLine);
  });

  it("explains a skipped draft instead of showing generic empty or running states", () => {
    const reason = "verifier_refuted_conf_0.98: the claim was not reproducible";
    mocks.finding = finding(null, reason);

    render(<PocPanelBody inv={investigation(["finding-1"])} pocMsg={undefined} />);

    expect(screen.getByText(`PoC drafting skipped: ${reason}`)).toBeTruthy();
    expect(screen.queryByText("no proof-of-concept drafted yet.")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows finding identity and only the recorded differential metadata and ASan artifact", () => {
    const report = "AddressSanitizer: heap-buffer-overflow\nREAD of size 4 at 0x602000000010";
    mocks.finding = {
      ...finding({ code: "print('crash')", language: "python", crashes_vulnerable: 3, crashes_patched: 0, asan_report: report, exit_code: 1 }),
      title: "Length check missing in parser",
    };
    render(<PocPanelBody inv={investigation(["finding-1"])} pocMsg={undefined} />);

    expect(screen.getByText("Length check missing in parser")).toBeTruthy();
    const run = screen.getByRole("region", { name: "PoC differential run" });
    expect(within(run).getByText("vulnerable build crashes; patched build does not")).toBeTruthy();
    expect(within(run).getByText("3/5 crashes")).toBeTruthy();
    expect(within(run).getByText("0/1 crashes")).toBeTruthy();
    expect(within(run).getByText("1", { selector: "dd" })).toBeTruthy();
    expect(within(run).getByText("captured", { selector: "dd" })).toBeTruthy();

    fireEvent.click(screen.getByText("captured ASan report"));
    expect(screen.getByLabelText("ASan report").textContent).toBe(report);
  });

  it("copies and downloads the exact stored source without normalization", async () => {
    const stored = "import requests\n\nresponse = requests.get('http://target/?q=a+b')\nprint(response.content)\n";
    mocks.finding = finding({ code: stored, language: "python", crashes_vulnerable: 1, crashes_patched: 0, asan_report: "", exit_code: 1 });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    let downloaded: Blob | null = null;
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn((blob: Blob) => {
      downloaded = blob;
      return "blob:poc";
    }) });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    let filename = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      filename = this.download;
    });
    render(<PocPanelBody inv={investigation(["finding-1"])} pocMsg={undefined} />);

    fireEvent.click(screen.getByRole("button", { name: "copy code" }));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(stored);
    fireEvent.click(screen.getByRole("button", { name: "download code" }));

    expect(filename).toBe("finding-1-poc.py");
    const blob = downloaded as Blob | null;
    expect(blob).not.toBeNull();
    expect(await blob?.text()).toBe(stored);
  });

  it("requires confirmation before replacing an existing PoC", async () => {
    mocks.finding = finding({ code: "print('existing')", language: "python", crashes_vulnerable: 1, crashes_patched: 0, asan_report: "", exit_code: 1 });
    render(<PocPanelBody inv={investigation(["finding-1"])} pocMsg={undefined} />);

    fireEvent.click(screen.getByRole("button", { name: "redraft PoC" }));
    expect(screen.getByRole("alertdialog", { name: "Replace the existing PoC?" })).toBeTruthy();
    expect(mocks.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep existing PoC" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.mutate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "redraft PoC" }));
    fireEvent.click(screen.getByRole("button", { name: "Queue replacement" }));
    expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith("finding-1", expect.objectContaining({ onSuccess: expect.any(Function), onError: expect.any(Function) }));
  });

  it("queues a first draft directly when there is no PoC to replace", () => {
    mocks.finding = finding(null);
    render(<PocPanelBody inv={investigation(["finding-1"])} pocMsg={undefined} />);

    fireEvent.click(screen.getByRole("button", { name: "draft PoC" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith("finding-1", expect.objectContaining({ onSuccess: expect.any(Function) }));
  });
});
