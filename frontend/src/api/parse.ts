/**
 * Boundary-parser toolkit for opaque JSON responses.
 *
 * The console pages consume backend rows that TypeScript sees as
 * `Record<string, unknown>` (the DataPage row-callback signature) or
 * `unknown` (payload dicts inside malware/vr messages). Every page parses
 * the row ONCE at the boundary with the narrowers below instead of
 * re-deriving each field with an inline `typeof` check and an `as` cast at
 * every render site (the pattern flagged by anti-slop -- see #229).
 *
 * The narrowers return `null` when a field is missing or has the wrong
 * shape; callers apply their own default (`?? "\u2014"`, `?? 0`, `?? []`),
 * keeping intent explicit at the call site.
 *
 * Deliberately dependency-free: the row shapes are few and stable, and
 * hand-rolled narrowers keep the boundary explicit.
 */

import { ApiError } from "./client";

/** Surface only bounded transport-sanitized text or documented 4xx detail
 * fields. Raw response bodies, stack-like exceptions and unexpected 5xx
 * payloads never become trusted operator copy. */
export function apiErrDetail(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.trusted && !err.message.trimStart().startsWith("{")) return err.message;
    if (!err.trusted && err.status >= 500) return `The service could not complete the request (HTTP ${err.status}).`;
    try {
      const parsed: unknown = JSON.parse(err.message);
      const obj = asRecord(parsed);
      const envelope = obj ? asRecord(obj.data) : null;
      const detail = obj?.detail ?? envelope?.detail;
      if (typeof detail === "string" && detail.trim() !== "") return detail.trim().slice(0, 1000);
      if (Array.isArray(detail)) {
        const messages = detail.flatMap((item) => {
          const row = asRecord(item);
          if (!row || typeof row.msg !== "string") return [];
          const location = Array.isArray(row.loc)
            ? row.loc.filter((part): part is string | number => typeof part === "string" || typeof part === "number").join(".")
            : "";
          return [location ? `${location}: ${row.msg}` : row.msg];
        });
        if (messages.length > 0) return messages.join("; ").slice(0, 1000);
      }
    } catch {
      // Non-JSON and malformed bodies are not trusted UI copy.
    }
    return `The request was rejected (HTTP ${err.status}).`;
  }
  return err instanceof Error ? err.message.slice(0, 1000) : "The request failed.";
}

/** Narrow `v` to a plain object or `null`. */
export function asRecord(v: unknown): Record<string, unknown> | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  // SAFETY: a non-null, non-array object is a JSON object; its member values stay `unknown`
  // and every reader in this module narrows them before use.
  return v as Record<string, unknown>;
}

/** Query-boundary assertions for endpoints whose consumers require a JSON
 * object or an array of row objects. TypeScript's response generic is only a
 * compile-time claim; these checks turn malformed success payloads into named,
 * retryable query errors before any consumer calls map/filter or reads rows. */
export function expectRecord(v: unknown, label: string): Record<string, unknown> {
  const record = asRecord(v);
  if (!record) throw new Error(`${label}: expected a JSON object.`);
  return record;
}

export function expectRecordArray<T extends object = Record<string, unknown>>(v: unknown, label: string): T[] {
  if (!Array.isArray(v)) throw new Error(`${label}: expected a JSON array.`);
  return v.map((row, index) => expectRecord(row, `${label}[${index}]`) as unknown as T);
}

/** Assert a numeric total at the response boundary. Falling back to zero here
 * would turn a malformed success payload into a plausible but false total. */
export function expectFiniteNumber(v: unknown, label: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new Error(`${label}: expected a finite number.`);
  }
  return v;
}

export function expectNonNegativeInteger(v: unknown, label: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
    throw new Error(`${label}: expected a non-negative integer.`);
  }
  return v;
}

export function expectStringArray(record: Record<string, unknown>, key: string, label: string, required = false): void {
  const value = record[key];
  if (value === undefined || value === null) {
    if (required) throw new Error(`${label}.${key}: expected an array of strings.`);
    return;
  }
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new Error(`${label}.${key}: expected an array of strings.`);
  }
}

/** Read `o[k]` when it's a string; `null` otherwise. */
export function readStr(o: Record<string, unknown>, k: string): string | null {
  const v = o[k];
  return typeof v === "string" ? v : null;
}

/** Read `o[k]` when it's a finite number; `null` otherwise. */
export function readNum(o: Record<string, unknown>, k: string): number | null {
  const v = o[k];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Read `o[k]` when it's an array; `null` otherwise. */
export function readArray(o: Record<string, unknown>, k: string): unknown[] | null {
  const v = o[k];
  return Array.isArray(v) ? v : null;
}

/** Read `o[k]` when it's a boolean; `null` otherwise. */
export function readBool(o: Record<string, unknown>, k: string): boolean | null {
  const v = o[k];
  return typeof v === "boolean" ? v : null;
}

/** Read `o[k]` as an array keeping only its plain-object elements; `[]` when
 * the field is missing or not an array. */
export function readRecordArray(o: Record<string, unknown>, k: string): Record<string, unknown>[] {
  const v = o[k];
  if (!Array.isArray(v)) return [];
  const out: Record<string, unknown>[] = [];
  for (const el of v) {
    const r = asRecord(el);
    if (r) out.push(r);
  }
  return out;
}

/** Read `o[k]` as an array keeping only its string elements; `[]` when the
 * field is missing or not an array. */
export function readStrArray(o: Record<string, unknown>, k: string): string[] {
  const v = o[k];
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const el of v) {
    if (typeof el === "string") out.push(el);
  }
  return out;
}
