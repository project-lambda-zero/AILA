export type ApiDateInput = number | string | Date;

export type ApiDateFormat = "timestamp" | "datetime" | "long";

const TIMESTAMP_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const TIMEZONE_LESS_DATETIME = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

const DATE_TIME = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "UTC",
  timeZoneName: "short",
});

const LONG_DATE_TIME = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "long",
  timeZone: "UTC",
});

/** Parse API timestamps without allowing the browser timezone to reinterpret
 * timezone-less ISO values. Numeric API timestamps are Unix seconds. */
export function parseApiDate(value: ApiDateInput): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;

  const trimmed = String(value).trim();
  let normalized = trimmed;

  if (DATE_ONLY.test(trimmed)) normalized = `${trimmed}T00:00:00Z`;
  else if (TIMEZONE_LESS_DATETIME.test(trimmed)) normalized = `${trimmed.replace(" ", "T")}Z`;

  const numeric = Number(value);

  const date = trimmed !== "" && Number.isFinite(numeric)
    ? new Date(numeric * 1000)
    : new Date(normalized);

  return Number.isNaN(date.getTime()) ? null : date;
}

/** Format API dates in UTC so every surface presents the same instant. */
export function formatApiDate(value: ApiDateInput, format: ApiDateFormat = "datetime"): string {
  const date = parseApiDate(value);

  if (!date) return String(value);

  if (format === "datetime") return DATE_TIME.format(date);

  if (format === "long") return LONG_DATE_TIME.format(date);

  const pad = (part: number): string => String(part).padStart(2, "0");

  return `${pad(date.getUTCDate())} ${TIMESTAMP_MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, `
    + `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} UTC`;
}
