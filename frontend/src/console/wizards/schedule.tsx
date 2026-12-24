/** Shared schedule step for the cron-driven wizards: preset picker + custom
 * cron + live "resolved schedule" preview (cron, plain english, next 3 runs).
 * The preview computes with the same 5-field parser the backend uses. */

import type { JSX } from "react";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CRON_PRESETS, WEEKDAY_NAMES, formatFireTime, humanizeCron, nextRuns } from "../pages/cronPreview";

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
  const preset = CRON_PRESETS.find((p) => p.id === st.presetId);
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
  occurrencePolicy,
}: {
  st: ScheduleState;
  onChange: (patch: Partial<ScheduleState>) => void;
  occurrencePolicy?: string;
}): JSX.Element {
  const preset = CRON_PRESETS.find((p) => p.id === st.presetId) ?? null;
  const expr = cronFromSchedule(st);
  const preview = nextRuns(expr, 3);
  return (
    <FieldGroup className="automation-schedule-picker">
      <FieldDescription>
        pick a preset or supply a raw cron string. the preview below shows the next three fire times computed by the same 5-field parser the backend uses (croniter). schedules run in utc.
      </FieldDescription>
      {occurrencePolicy ? <FieldDescription>{occurrencePolicy}</FieldDescription> : null}
      <Field>
        <FieldLabel htmlFor="schedule-preset">preset</FieldLabel>
        <Select value={st.presetId} onValueChange={(value) => {
          if (value !== null) onChange({ presetId: value });
        }}>
          <SelectTrigger id="schedule-preset" aria-label="preset" className="w-full font-mono text-[13px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CRON_PRESETS.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.label}
              </SelectItem>
            ))}
            <SelectItem value="custom">custom cron (5 fields, utc)</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      {preset && (preset.needsTime || preset.needsWeekday || preset.needsDayOfMonth) ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-2.5">
          {preset.needsTime ? (
            <Field>
              <FieldLabel htmlFor="schedule-time">time (utc)</FieldLabel>
              <Input
                id="schedule-time"
                type="time"
                value={`${String(st.hour).padStart(2, "0")}:${String(st.minute).padStart(2, "0")}`}
                onChange={(event): void => {
                  const [hours, minutes] = event.target.value.split(":");
                  onChange({ hour: Number(hours) || 0, minute: Number(minutes) || 0 });
                }}
                className="font-mono text-[13px]"
              />
            </Field>
          ) : null}
          {preset.needsWeekday ? (
            <Field>
              <FieldLabel htmlFor="schedule-weekday">weekday</FieldLabel>
              <Select value={String(st.weekday)} onValueChange={(value) => {
                if (value !== null) onChange({ weekday: Number(value) });
              }}>
                <SelectTrigger id="schedule-weekday" aria-label="weekday" className="w-full font-mono text-[13px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {WEEKDAY_NAMES.map((name, index) => (
                    <SelectItem key={name} value={String(index)}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
          {preset.needsDayOfMonth ? (
            <Field>
              <FieldLabel htmlFor="schedule-day-of-month">day of month (1-28)</FieldLabel>
              <Input
                id="schedule-day-of-month"
                type="number"
                min={1}
                max={28}
                value={st.dayOfMonth}
                onChange={(event): void => {
                  const value = Number(event.target.value);
                  onChange({ dayOfMonth: Number.isFinite(value) ? Math.max(1, Math.min(28, value)) : 1 });
                }}
                className="font-mono text-[13px]"
              />
            </Field>
          ) : null}
        </div>
      ) : null}
      {st.presetId === "custom" ? (
        <Field>
          <FieldLabel htmlFor="schedule-custom-cron">custom cron (minute hour dom month dow)</FieldLabel>
          <Input
            id="schedule-custom-cron"
            value={st.customExpr}
            placeholder="0 9 * * 1-5"
            onChange={(event): void => onChange({ customExpr: event.target.value })}
            className="font-mono text-[13px]"
          />
          <FieldDescription>
            the server (croniter) is still the validator. this preview understands the common shapes; anything more exotic still submits and the server will accept or reject it on POST.
          </FieldDescription>
        </Field>
      ) : null}
      <Card size="sm" className="gap-2 bg-muted/30">
        <CardHeader>
          <CardTitle className="text-xs uppercase tracking-[0.14em] text-muted-foreground">resolved schedule</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="automation-schedule-preview grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
            <dt className="text-muted-foreground">cron</dt>
            <dd className="min-w-0 break-all font-mono text-foreground">{expr || "—"}</dd>
            <dt className="text-muted-foreground">in plain english</dt>
            <dd className="text-foreground">{expr ? humanizeCron(expr) : "—"}</dd>
            <dt className="text-muted-foreground">next 3 runs</dt>
            <dd className="flex flex-col gap-0.5 text-foreground">
              {preview.length > 0
                ? preview.map((date) => <span key={date.toISOString()}>{formatFireTime(date)}</span>)
                : <span className="text-destructive">no fire time in the next 370 days -- check the expression</span>}
            </dd>
          </dl>
        </CardContent>
      </Card>
    </FieldGroup>
  );
}
