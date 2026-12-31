// @vitest-environment jsdom

import { useState } from "react";
import type { JSX } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SchedulePicker, initialSchedule } from "./schedule";
import { formatFireTime, weekdayNames } from "../pages/cronPreview";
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
  vi.useFakeTimers();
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
    expect(screen.getByText("every day at 18:45 UTC")).toBeTruthy();
    expect(screen.getByText(formatFireTime(new Date("2026-12-17T18:45:00Z")))).toBeTruthy();
    expect(screen.getByText(formatFireTime(new Date("2026-12-18T18:45:00Z")))).toBeTruthy();
    expect(screen.getByText(formatFireTime(new Date("2026-12-19T18:45:00Z")))).toBeTruthy();
  });

  it("keeps weekly weekday selection and cron generation in sync", () => {
    render(<ScheduleHarness />);

    chooseOption("preset", "weekly on the selected weekday and time");
    chooseOption("weekday", weekdayNames()[3]);

    expect(screen.getByText("0 9 * * 3")).toBeTruthy();
    expect(screen.getByText("every Wednesday at 09:00 UTC")).toBeTruthy();
    expect(screen.getByText(formatFireTime(new Date("2026-12-23T09:00:00Z")))).toBeTruthy();
  });

  it("previews supported custom cron and reports invalid input without advancing time", () => {
    render(<ScheduleHarness />);

    chooseOption("preset", "custom cron (5 fields, utc)");
    const custom = screen.getByLabelText("custom cron (minute hour dom month dow)");
    fireEvent.change(custom, { target: { value: "*/15 9 * * 1-5" } });

    expect(screen.getAllByText("*/15 9 * * 1-5").length).toBeGreaterThan(0);
    expect(screen.getByText(formatFireTime(new Date("2026-12-17T09:00:00Z")))).toBeTruthy();
    expect(screen.getByText(formatFireTime(new Date("2026-12-17T09:15:00Z")))).toBeTruthy();
    expect(screen.getByText(formatFireTime(new Date("2026-12-17T09:30:00Z")))).toBeTruthy();

    fireEvent.keyDown(custom, { key: "Enter" });
    expect(screen.getByText(formatFireTime(new Date("2026-12-17T09:00:00Z")))).toBeTruthy();
    fireEvent.change(custom, { target: { value: "not cron" } });
    expect(screen.getByText("no fire time in the next 370 days -- check the expression")).toBeTruthy();
    expect(screen.queryByText(formatFireTime(new Date("2026-12-17T09:00:00Z")))).toBeNull();
  });
});
