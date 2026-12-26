/** Shared schedule step for cron-driven wizards. */

import type { JSX } from "react";

import { css } from "../css";
import { CRON_PRESETS, WEEKDAY_NAMES, formatFireTime, humanizeCron, nextRuns } from "../pages/cronPreview";
import { FieldError } from "./controls";
import { fieldCol, helpText, inputStyle, labelStyle, selectStyle } from "./fields";

export interface ScheduleState {
  presetId: string;
  hour: number;
  minute: number;
  weekday: number;
  dayOfMonth: number;
  customExpr: string;
}

export const initialSchedule: ScheduleState = {
  presetId: "daily",
  hour: 9,
  minute: 0,
  weekday: 1,
  dayOfMonth: 1,
  customExpr: "0 9 * * *",
};

export function cronFromSchedule(st: ScheduleState): string {
  if (st.presetId === "custom") return st.customExpr.trim();
  const preset = CRON_PRESETS.find((item) => item.id === st.presetId);
  if (!preset) return "";
  return preset.build({
    hour: st.hour,
    minute: st.minute,
    weekday: st.weekday,
    dayOfMonth: st.dayOfMonth,
  });
}

export function SchedulePicker({
  st,
  onChange,
  idPrefix = "wizard-schedule",
  error,
}: {
  st: ScheduleState;
  onChange: (patch: Partial<ScheduleState>) => void;
  idPrefix?: string;
  error?: string;
}): JSX.Element {
  const preset = CRON_PRESETS.find((item) => item.id === st.presetId) ?? null;
  const expression = cronFromSchedule(st);
  const preview = nextRuns(expression, 3);
  const presetId = `${idPrefix}-preset`;
  const expressionId = `${idPrefix}-expression`;
  const errorFieldId = st.presetId === "custom" ? expressionId : presetId;
  const errorId = `${errorFieldId}-error`;

  return (
    <div style={css("display:flex;flex-direction:column;gap:16px;min-width:0;")}>
      <p style={helpText}>
        Choose a preset or enter a five-field cron expression. The preview uses the same parser as the backend. All schedules run in UTC.
      </p>
      <div style={fieldCol}>
        <label htmlFor={presetId} style={labelStyle}>Schedule preset</label>
        <select
          id={presetId}
          value={st.presetId}
          aria-invalid={Boolean(error && st.presetId !== "custom")}
          aria-describedby={error && st.presetId !== "custom" ? errorId : undefined}
          onChange={(event) => onChange({ presetId: event.target.value })}
          style={selectStyle}
        >
          {CRON_PRESETS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          <option value="custom">Custom cron (five fields, UTC)</option>
        </select>
      </div>

      {preset && (preset.needsTime || preset.needsWeekday || preset.needsDayOfMonth) ? (
        <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(160px,100%),1fr));gap:12px;")}>
          {preset.needsTime ? (
            <div style={fieldCol}>
              <label htmlFor={`${idPrefix}-time`} style={labelStyle}>Time (UTC)</label>
              <input
                id={`${idPrefix}-time`}
                type="time"
                value={`${String(st.hour).padStart(2, "0")}:${String(st.minute).padStart(2, "0")}`}
                onChange={(event) => {
                  const [hour, minute] = event.target.value.split(":");
                  onChange({ hour: Number(hour) || 0, minute: Number(minute) || 0 });
                }}
                style={inputStyle}
              />
            </div>
          ) : null}
          {preset.needsWeekday ? (
            <div style={fieldCol}>
              <label htmlFor={`${idPrefix}-weekday`} style={labelStyle}>Weekday</label>
              <select id={`${idPrefix}-weekday`} value={st.weekday} onChange={(event) => onChange({ weekday: Number(event.target.value) })} style={selectStyle}>
                {WEEKDAY_NAMES.map((name, index) => <option key={name} value={index}>{name}</option>)}
              </select>
            </div>
          ) : null}
          {preset.needsDayOfMonth ? (
            <div style={fieldCol}>
              <label htmlFor={`${idPrefix}-day`} style={labelStyle}>Day of month (1–28)</label>
              <input
                id={`${idPrefix}-day`}
                type="number"
                min={1}
                max={28}
                value={st.dayOfMonth}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  onChange({ dayOfMonth: Number.isFinite(value) ? Math.max(1, Math.min(28, value)) : 1 });
                }}
                style={inputStyle}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {st.presetId === "custom" ? (
        <div style={fieldCol}>
          <label htmlFor={expressionId} style={labelStyle}>Custom cron (minute, hour, day, month, weekday)</label>
          <input
            id={expressionId}
            style={inputStyle}
            value={st.customExpr}
            placeholder="0 9 * * 1-5"
            aria-invalid={Boolean(error)}
            aria-describedby={error ? `${errorId} ${expressionId}-help` : `${expressionId}-help`}
            onChange={(event) => onChange({ customExpr: event.target.value })}
          />
          <span id={`${expressionId}-help`} style={helpText}>
            The server validates the expression on submit. This preview supports common cron shapes; more advanced expressions remain available.
          </span>
        </div>
      ) : null}

      <section aria-label="Resolved schedule" style={css("padding:12px;border:1px solid var(--border-soft);border-radius:4px;background:var(--surface-sunk);display:flex;flex-direction:column;gap:8px;")}>
        <h4 style={css("margin:0;font-size:14px;color:var(--text-primary);")}>Resolved schedule</h4>
        <dl style={css("display:grid;grid-template-columns:minmax(110px,auto) minmax(0,1fr);gap:6px 12px;margin:0;font-size:14px;")}>
          <dt style={css("color:var(--text-muted);")}>Cron</dt>
          <dd style={css("margin:0;font-family:var(--font-mono);overflow-wrap:anywhere;")}>{expression || "—"}</dd>
          <dt style={css("color:var(--text-muted);")}>In plain English</dt>
          <dd style={css("margin:0;")}>{expression ? humanizeCron(expression) : "—"}</dd>
          <dt style={css("color:var(--text-muted);")}>Next three runs</dt>
          <dd style={css("margin:0;display:flex;flex-direction:column;gap:4px;")}>
            {preview.length > 0
              ? preview.map((date) => <span key={date.toISOString()}>{formatFireTime(date)}</span>)
              : <span style={css("color:var(--status-warn);")}>No fire time in the next 370 days. Check the expression.</span>}
          </dd>
        </dl>
        <FieldError fieldId={errorFieldId} message={error} />
      </section>
    </div>
  );
}
