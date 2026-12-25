import { readStr } from "../../../../api/parse";
import type { Branch, McpCall, Message } from "../../../../api/types";
import { parseTool, turnProse } from "../parsers";
import type { Persona } from "../persona";
import { VR_TOOL_ARG_KEYS } from "./constants";

// One tool call as the agent issued it (message-derived MCP view).
export interface ToolCallRow {
  id: string;
  tool: string;
  server: string | null;
  arg: string | null;
  persona: string;
  status: "ok" | "hard-blocked";
  turn: number | null;
  reasoning: string;
  expected: string;
}

export function deriveToolCalls(msgs: readonly Message[], resolvePersona: (m: Message) => Persona): ToolCallRow[] {
  return msgs
    .filter((m) => m.payload_kind === "tool_call")
    .map((m) => {
      const p = m.payload ?? {};
      const { tool, arg } = parseTool(p, VR_TOOL_ARG_KEYS);
      const full = tool ?? "tool";
      const dot = full.indexOf(".");
      const server = dot > 0 ? full.slice(0, dot) : null;
      const name = dot > 0 ? full.slice(dot + 1) : full;
      const prose = turnProse(m).toLowerCase();
      const status = /blocked|refused|hard-blocked/.test(prose) ? "hard-blocked" : "ok";
      return {
        id: m.id,
        tool: name,
        server,
        arg,
        persona: resolvePersona(m).name,
        status,
        turn: m.at_turn ?? null,
        reasoning: readStr(p, "reasoning") ?? "",
        expected: readStr(p, "expected_observation") ?? "",
      };
    });
}

// A PoC is an authored exploit script or request, not decompiled source --
// so pseudocode does not qualify. Explicit PoC/outcome payloads and the
// poc_code field may be one-line requests; generic transcript code remains
// conservative to avoid mistaking a one-line tool expression for a PoC.
export function pocCodeFromMessage(m: Message): string {
  const p = m.payload ?? {};
  return readStr(p, "poc_code") ?? readStr(p, "script_content") ?? readStr(p, "code") ?? "";
}

export function findPocMessage(msgs: readonly Message[]): Message | undefined {
  return msgs.find((m) => {
    const code = pocCodeFromMessage(m);
    const t = code.trim();
    if (!t || /^(none|n\/a|null|-)$/i.test(t)) return false;
    const explicitlyIdentified = m.payload_kind === "poc_script" || m.payload_kind.startsWith("outcome_") || readStr(m.payload ?? {}, "poc_code") !== null;
    if (explicitlyIdentified) return true;
    const multilineScript = t.length > 20 && t.includes("\n");
    const oneLineHttp = !/[\r\n]/.test(t) && /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S+\s+HTTP\/\d(?:\.\d+)?$/i.test(t);
    return multilineScript || oneLineHttp;
  });
}

// A crash artifact is sanitizer/crash output, not a generic tool error.
export function findCrashMessage(msgs: readonly Message[]): Message | undefined {
  return msgs.find((m) => /addresssanitizer|use-after-free|heap-(?:use|buffer)|==\d+==\s*error|\bsanitizer\b/i.test(turnProse(m)));
}

// One row of the ORACLE layout's MCP CALLS pane plus its DETAIL rows.
export interface McpDisplayRow {
  id: string;
  label: string;
  server: string | null;
  persona: string;
  status: string;
  latency: number | null;
  rows: [string, string][];
  body: string;
}

// The per-investigation MCP call log (with latency) when present; otherwise
// the tool-call-derived view.
export function buildMcpDisplay(mcpData: readonly McpCall[], toolCalls: readonly ToolCallRow[], branchMap: ReadonlyMap<string, Branch>): McpDisplayRow[] {
  return mcpData.length > 0
    ? mcpData.map((c) => {
        const persona = (branchMap.get(c.branch_id ?? "")?.persona_voice ?? "").toUpperCase();
        const status = c.status === "ready" ? "ok" : c.status === "pending" ? "pending" : "error";
        const rows: [string, string][] = [["action", c.action]];
        if (c.server_id) rows.push(["server", c.server_id]);
        if (persona) rows.push(["persona", persona]);
        rows.push(["status", c.status]);
        if (c.latency_ms != null) rows.push(["latency", `${c.latency_ms}ms`]);
        if (c.http_status != null) rows.push(["http", String(c.http_status)]);
        if (c.turn_number != null) rows.push(["turn", `t${c.turn_number}`]);
        if (c.called_at) rows.push(["at", c.called_at]);
        return { id: c.id, label: c.action, server: c.server_id, persona, status, latency: c.latency_ms ?? null, rows, body: c.error_excerpt ?? "" };
      })
    : toolCalls.map((c) => {
        const rows: [string, string][] = [["tool", c.tool]];
        if (c.server) rows.push(["server", c.server]);
        if (c.persona) rows.push(["persona", c.persona]);
        rows.push(["status", c.status]);
        if (c.turn != null) rows.push(["turn", `t${c.turn}`]);
        if (c.arg) rows.push(["args", c.arg]);
        if (c.expected) rows.push(["expects", c.expected]);
        return { id: c.id, label: c.tool, server: c.server, persona: c.persona, status: c.status === "ok" ? "ok" : "error", latency: null, rows, body: c.reasoning || c.arg || "" };
      });
}
