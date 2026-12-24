// @vitest-environment jsdom

import { useState } from "react";
import type { JSX } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SchedulePicker, initialSchedule } from "./schedule";
import type { ScheduleState } from "./schedule";

function ScheduleHarness(): JSX.Element {
  const [schedule, setSchedule] = useState<ScheduleState>(initialSchedule);
  return <SchedulePicker st={schedule} onChange={(patch) => setSchedule((current) => ({ ...current, ...patch }))} />;
}

function chooseOption(controlName: string, optionName: string): void {
  fireEvent.click(screen.getByRole("combobox", { name: controlName }));
  const option = screen.getByRole("option", { name: optionName });
  fireEvent.pointerDown(option, { pointerType: "mouse", button: 0 });
  fireEvent.click(option, { button: 0 });
}

beforeEach(() => {
  vi.setSystemTime(new Date("2026-12-17T08:00:00Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("SchedulePicker", () => {
  it("resolves time edits into cron, plain language, and three UTC previews", () => {
    render(<ScheduleHarness />);

    fireEvent.change(screen.getByLabelText("time (utc)"), { target: { value: "18:45" } });

    expect(screen.getByText("45 18 * * *")).toBeTruthy();
    expect(screen.getByText("every day at 18:45 utc")).toBeTruthy();
    expect(screen.getByText("2026-12-17 18:45 utc")).toBeTruthy();
    expect(screen.getByText("2026-12-18 18:45 utc")).toBeTruthy();
    expect(screen.getByText("2026-12-19 18:45 utc")).toBeTruthy();
  });

  it("keeps weekly weekday selection and cron generation in sync", () => {
    render(<ScheduleHarness />);

    chooseOption("preset", "weekly on a chosen weekday at HH:MM");
    chooseOption("weekday", "wed");

    expect(screen.getByText("0 9 * * 3")).toBeTruthy();
    expect(screen.getByText("every wednesday at 09:00 utc")).toBeTruthy();
    expect(screen.getByText("2026-12-23 09:00 utc")).toBeTruthy();
  });

  it("previews supported custom cron and reports invalid input without advancing time", () => {
    render(<ScheduleHarness />);

    chooseOption("preset", "custom cron (5 fields, utc)");
    const custom = screen.getByLabelText("custom cron (minute hour dom month dow)");
    fireEvent.change(custom, { target: { value: "*/15 9 * * 1-5" } });

    expect(screen.getAllByText("*/15 9 * * 1-5").length).toBeGreaterThan(0);
    expect(screen.getByText("2026-12-17 09:00 utc")).toBeTruthy();
    expect(screen.getByText("2026-12-17 09:15 utc")).toBeTruthy();
    expect(screen.getByText("2026-12-17 09:30 utc")).toBeTruthy();

    fireEvent.keyDown(custom, { key: "Enter" });
    expect(screen.getByText("2026-12-17 09:00 utc")).toBeTruthy();
    fireEvent.change(custom, { target: { value: "not cron" } });
    expect(screen.getByText("no fire time in the next 370 days -- check the expression")).toBeTruthy();
    expect(screen.queryByText("2026-12-17 09:00 utc")).toBeNull();
  });
});
