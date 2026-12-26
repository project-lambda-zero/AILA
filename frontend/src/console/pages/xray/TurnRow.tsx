import { Suspense, useId } from "react";
import type { CSSProperties, Dispatch, JSX, ReactNode, SetStateAction } from "react";

import { readStr } from "../../../api/parse";
import type { Message } from "../../../api/types";
import { css } from "../../css";
import StructuredValue from "../StructuredValue";
import { LazyCodeBlock } from "./LazyCode";
import { Section } from "./Section";
import { clockTime, toolCallView, turnProse, turnType } from "./parsers";
import type { Persona } from "./persona";
import { turnDetail } from "./turnDetail";
import { H, sectionProse } from "./theme";

// One card = one action + its output: a tool_call plus the result message(s)
// that follow it, or a standalone reasoning / submission message. Collapsed
// shows the action's headline reasoning; expanded splits into REASONING /
// TOOL / OUTPUT sections so the three are visually distinct -- not one wall.
export function TurnRow({
  group,
  resolvePersona,
  showClock,
  open,
  onToggle,
  headerAction,
}: {
  group: Message[];
  resolvePersona: (m: Message) => Persona;
  showClock: boolean; // VR shows the step clock; malware does not.
  open: boolean;
  onToggle: () => void;
  // Module-specific control rendered in the card header (malware: operator
  // message ACK). Its clicks must not toggle the card.
  headerAction?: (group: readonly Message[]) => ReactNode;
}): JSX.Element {
  const primary = group[0];
  const { name, role, tone } = resolvePersona(primary);
  // A turn is a submission if ANY step is an outcome review / submit; engine
  // turns are the engine's own (no persona). Both get an attention colour --
  // engine lavender, submission mint (the mock's "submit" tone).
  const isSubmit = group.some((s) => turnType(s.payload_kind || "text") === "submit");
  const isEngine = name === "Engine";
  const hasTool = group.some((s) => (s.payload_kind || "") === "tool_call");
  const type = isSubmit ? "submit" : hasTool ? "tool run" : turnType(primary.payload_kind || "text");
  // Headline = the first step carrying real prose (usually the tool_call
  // reasoning); tool results often have empty prose.
  const headline = group.map(turnProse).find((t) => t.trim()) || turnProse(primary);
  const turnNo = typeof primary.at_turn === "number" ? `t${primary.at_turn}` : "";
  const cardTone = isEngine ? H.lav : tone;
  const signal = isSubmit ? H.mint : isEngine ? H.lav : tone;
  const attention = isSubmit || isEngine;
  // Structured split for the expanded card: the action (a tool_call) and its
  // output (the messages after it). Sections are colour-coded so reasoning,
  // tool and output read as three distinct things, not one wash.
  const toolMsg = (primary.payload_kind || "") === "tool_call" ? primary : null;
  const results = toolMsg ? group.slice(1) : group;
  const view = toolMsg ? toolCallView(toolMsg.payload ?? {}) : null;
  const detailsId = useId();
  const turnStyle = { "--turn-tone": signal, "--turn-persona": cardTone } as CSSProperties;
  return (
    <article className={`xray-turn${attention ? " xray-turn-attention" : ""}`} style={turnStyle}>
      <div className="xray-turn-top">
        <button
          type="button"
          className="xray-turn-toggle"
          aria-expanded={open}
          aria-controls={detailsId}
          onClick={onToggle}
        >
          <span className="xray-turn-meta">
            <span className="xray-turn-persona">{name}</span>
            {role && role !== name ? <span className="xray-turn-role">{role}</span> : null}
            {showClock && clockTime(primary.created_at) ? <span className="xray-turn-clock">{clockTime(primary.created_at)}</span> : null}
            {turnNo ? <span className="xray-turn-number">{turnNo}</span> : null}
            <span className="xray-turn-type">{type.replace(/_/g, " ")}</span>
            <span className="xray-turn-chevron" aria-hidden="true">{open ? "▾" : "▸"}</span>
          </span>
          {!open ? <span className="xray-turn-headline">{headline}</span> : null}
        </button>
        {headerAction ? <div className="xray-turn-header-action">{headerAction(group)}</div> : null}
      </div>
      {open ? (
        <div id={detailsId} className="xray-turn-details">
          {view ? (
            <>
              {view.reasoning.trim() ? (
                <Section label="reasoning" color={H.lav}>
                  <div style={sectionProse}>{view.reasoning}</div>
                  {view.expects.trim() ? (
                    <div style={css("margin-top:8px;font-size:16px;line-height:1.5;color:var(--text-muted);")}>
                      <span style={css("font-size:14px;font-weight:600;color:var(--text-muted);margin-right:8px;")}>Expected observation</span>
                      {view.expects}
                    </div>
                  ) : null}
                </Section>
              ) : null}
              <Section label={view.tool ? "tool" : "action"} color={H.mint}>
                {view.tool ? (
                  <div style={css("display:inline-flex;align-items:center;gap:7px;padding:3px 9px;background:color-mix(in srgb,var(--status-ok) 12%,transparent);border:1px solid color-mix(in srgb,var(--status-ok) 32%,transparent);border-radius:2px;")}>
                    <span style={css("width:6px;height:6px;background:var(--status-ok);flex:0 0 auto;border-radius:1px;")} />
                    <span style={css("font-size:14px;font-family:var(--font-mono);color:var(--text-primary);overflow-wrap:anywhere;")}>{view.tool}</span>
                  </div>
                ) : null}
                {Object.keys(view.args).length ? (
                  <div style={css("margin-top:8px;")}>
                    <StructuredValue value={view.args} />
                  </div>
                ) : null}
                {view.script.trim() ? (
                  <div className="xray-code-frame" style={css("margin-top:8px;")}>
                    <Suspense fallback={<div className="xray-code-loading" role="status">Loading code viewer…</div>}>
                      <LazyCodeBlock code={view.script} language="python" />
                    </Suspense>
                  </div>
                ) : null}
              </Section>
              {results.length ? (
                <Section label="output" color={H.amber}>
                  {results.map((m) => {
                    const outText = readStr(m.payload ?? {}, "text") ?? "";
                    return (
                      <div key={m.id} style={css("margin-bottom:7px;")}>
                        {outText.trim() ? (
                          <div className="xray-code-frame" style={css("margin-bottom:8px;")}>
                            <Suspense fallback={<div className="xray-code-loading" role="status">Loading output viewer…</div>}>
                              <LazyCodeBlock code={outText} language="text" />
                            </Suspense>
                          </div>
                        ) : null}
                        {turnDetail(m)}
                      </div>
                    );
                  })}
                </Section>
              ) : null}
            </>
          ) : (
            group.map((m) => {
              const op = turnProse(m);
              const k = turnType(m.payload_kind || "text");
              return (
                <Section key={m.id} label={k} color={k === "submit" ? H.mint : H.lav}>
                  {op.trim() ? <div style={sectionProse}>{op}</div> : null}
                  {turnDetail(m)}
                </Section>
              );
            })
          )}
        </div>
      ) : null}
    </article>
  );
}

// The TURNS stream: one TurnRow per action card, one card open at a time.
export function TurnList({
  groups,
  openTurn,
  setOpenTurn,
  resolvePersona,
  showClock,
  headerAction,
}: {
  groups: readonly Message[][];
  openTurn: string | null;
  setOpenTurn: Dispatch<SetStateAction<string | null>>;
  resolvePersona: (m: Message) => Persona;
  showClock: boolean;
  headerAction?: (group: readonly Message[]) => ReactNode;
}): JSX.Element {
  return (
    <>
      {groups.map((g) => {
        const key = g[0].id;
        return (
          <TurnRow
            key={key}
            group={g}
            resolvePersona={resolvePersona}
            showClock={showClock}
            headerAction={headerAction}
            open={openTurn === key}
            onToggle={() => setOpenTurn((cur) => (cur === key ? null : key))}
          />
        );
      })}
    </>
  );
}
