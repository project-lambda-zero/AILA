/** Step editors for the scheduled-report wizard: the live report-kind
 * catalog, the typed options form (a kind's declared config_schema), and the
 * raw key/value fallback editor. */

import { Plus } from "lucide-react";
import type { JSX, ReactNode } from "react";

import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import type { ScheduledReportKind, ScheduledReportKindOption } from "../../../api/scheduledReports";

/** Seed one option's initial value from its declared default. A boolean
 * defaults to false, a select with no default to its first option, and a
 * string (or a select with no options) to "". */
export function optionInitialValue(opt: ScheduledReportKindOption): string | boolean {
  if (opt.type === "boolean") return opt.default === true;
  if (opt.type === "select" && Array.isArray(opt.options) && opt.options.length > 0) {
    return typeof opt.default === "string" ? opt.default : opt.options[0];
  }
  return typeof opt.default === "string" ? opt.default : "";
}

export function KindCatalog({
  kinds,
  loading,
  error,
  onRetry,
  selectedType,
  onPick,
}: {
  kinds: ScheduledReportKind[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  selectedType: string;
  onPick: (reportType: string) => void;
}): JSX.Element {
  if (loading) {
    return <span className="inline-flex items-center gap-2 text-[13px] text-muted-foreground" role="status"><Spinner aria-hidden="true" />loading report kinds…</span>;
  }
  if (error) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
        <AlertAction><Button type="button" variant="outline" size="sm" onClick={onRetry}>Retry report kinds</Button></AlertAction>
      </Alert>
    );
  }
  return (
    <FieldGroup>
      <FieldDescription>
        a report kind is a server-side generator the scheduler can run on a cron. the catalog below reflects the live registry; pick one and configure its options on the next step.
      </FieldDescription>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-2">
        {kinds.map((kind) => {
          const active = kind.report_type === selectedType;
          return (
            <Button
              key={kind.report_type}
              type="button"
              variant="outline"
              aria-pressed={active}
              onClick={() => onPick(kind.report_type)}
              className={`flex h-auto min-h-20 flex-col items-start gap-1.5 whitespace-normal p-3 text-left font-mono ${active ? "border-primary bg-primary/10" : ""}`}
            >
              <span className="text-[13px] tracking-[0.04em] text-foreground">{kind.name}</span>
              <span className="text-xs tracking-[0.06em] text-muted-foreground">{kind.report_type}</span>
              <span className="text-[13px] leading-normal text-muted-foreground">{kind.description}</span>
            </Button>
          );
        })}
      </div>
    </FieldGroup>
  );
}

export function TypedOptionsForm({
  schema,
  values,
  onChange,
}: {
  schema: ScheduledReportKindOption[];
  values: Record<string, string | boolean>;
  onChange: (key: string, value: string | boolean) => void;
}): JSX.Element {
  return (
    <FieldGroup>
      <FieldDescription>
        configure the kind's options; required fields are marked. values are sent verbatim in the report's config_json.
      </FieldDescription>
      {schema.map((option) => {
        const current = values[option.key];
        const id = `scheduled-report-option-${option.key}`;
        const label = `${option.label}${option.required ? " (required)" : ""}`;
        let control: ReactNode;
        if (option.type === "boolean") {
          control = (
            <div className="flex min-h-8 items-center gap-2 text-muted-foreground">
              <Checkbox id={id} checked={current === true} onCheckedChange={(checked) => onChange(option.key, checked)} />
              <span>enabled</span>
            </div>
          );
        } else if (option.type === "select" && Array.isArray(option.options) && option.options.length > 0) {
          control = (
            <Select value={typeof current === "string" ? current : ""} onValueChange={(value) => onChange(option.key, value ?? "")}>
              <SelectTrigger id={id} className="w-full" aria-label={option.label}><SelectValue /></SelectTrigger>
              <SelectContent>
                {option.options.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}
              </SelectContent>
            </Select>
          );
        } else {
          control = <Input id={id} value={typeof current === "string" ? current : ""} onChange={(event) => onChange(option.key, event.target.value)} />;
        }
        return (
          <Field key={option.key}>
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            {control}
          </Field>
        );
      })}
    </FieldGroup>
  );
}

export interface KVRow {
  key: string;
  value: string;
}

export function KeyvalEditor({
  rows,
  onChange,
}: {
  rows: KVRow[];
  onChange: (rows: KVRow[]) => void;
}): JSX.Element {
  return (
    <FieldGroup>
      <FieldDescription>
        this kind does not declare typed options. any keys/values entered below are passed verbatim in the report's config_json.
      </FieldDescription>
      <div className="flex flex-col gap-1.5">
        {rows.map((row, index) => (
          <div key={index} className="grid grid-cols-[1fr_1fr_auto] gap-1.5">
            <Input
              aria-label={`Option ${index + 1} key`}
              placeholder="key"
              value={row.key}
              onChange={(event) => {
                const next = rows.slice();
                next[index] = { ...next[index], key: event.target.value };
                onChange(next);
              }}
            />
            <Input
              aria-label={`Option ${index + 1} value`}
              placeholder="value"
              value={row.value}
              onChange={(event) => {
                const next = rows.slice();
                next[index] = { ...next[index], value: event.target.value };
                onChange(next);
              }}
            />
            <Button type="button" variant="outline" onClick={() => onChange(rows.filter((_, rowIndex) => rowIndex !== index))}>
              remove
            </Button>
          </div>
        ))}
      </div>
      <Button type="button" variant="outline" className="self-start" onClick={() => onChange([...rows, { key: "", value: "" }])}>
        <Plus aria-hidden="true" /> add pair
      </Button>
    </FieldGroup>
  );
}

/** Collapse key/value rows into an object, dropping rows with empty keys. */
export function kvObjectFromRows(rows: KVRow[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (key === "") continue;
    out[key] = row.value;
  }
  return out;
}
