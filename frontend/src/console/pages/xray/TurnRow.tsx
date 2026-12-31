import { Suspense, memo, useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, JSX, ReactNode, SetStateAction } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { readStr } from "../../../api/parse";
import type { Message } from "../../../api/types";
import { css } from "../../css";
import { StructuredData } from "../../StructuredData";
import { LazyCodeBlock } from "./LazyCode";
import { stopClick } from "./actions";
import { Section } from "./Section";
import { clockTime, toolCallView, turnProse, turnType } from "./parsers";
import type { Persona } from "./persona";
import { turnDetail } from "./turnDetail";
import { H, argRowStyle, codePreStyle, sectionProse } from "./theme";

// One card = one action + its output: a tool_call plus the result message(s)
// that follow it, or a standalone reasoning / submission message. Collapsed
// shows the action's headline reasoning; expanded splits into REASONING /
// TOOL / OUTPUT sections so the three are visually distinct -- not one wall.
// Memoized so an unrelated parent re-render (poll tick, sibling pane state) does
// not re-render every card; the Monaco block mounts only inside the open branch.
export const TurnRow = memo(function TurnRow({
  group,
  resolvePersona,
  showClock,
  open,
  turnKey,
  onToggle,
  headerAction,
}: {
  group: Message[];
  resolvePersona: (m: Message) => Persona;
  showClock: boolean; // VR shows the step clock; malware does not.
  open: boolean;
  turnKey: string;
  onToggle: (turnKey: string) => void;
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
  const isEngine = name === "ENGINE";
  const hasTool = group.some((s) => (s.payload_kind || "") === "tool_call");
  const type = isSubmit ? "submit" : hasTool ? "tool run" : turnType(primary.payload_kind || "text");
  // Headline = the first step carrying real prose (usually the tool_call
  // reasoning); tool results often have empty prose.
  const headline = group.map((message) => turnProse(message)).find((t) => t.trim()) || turnProse(primary);
  const turnNo = typeof primary.at_turn === "number" ? `t${primary.at_turn}` : "";
  const cardTone = isEngine ? H.lav : tone;
  const signal = isSubmit ? H.mint : isEngine ? H.lav : tone;
  const badge = isSubmit ? H.mint : isEngine ? H.lav : H.amber;
  const attention = isSubmit || isEngine;
  // Structured split for the expanded card: the action (a tool_call) and its
  // output (the messages after it). Sections are colour-coded so reasoning,
  // tool and output read as three distinct things, not one wash.
  const toolMsg = (primary.payload_kind || "") === "tool_call" ? primary : null;
  const results = toolMsg ? group.slice(1) : group;
  const view = toolMsg ? toolCallView(toolMsg.payload ?? {}) : null;
  return (
    <div
      style={css(
        `display:flex;flex-direction:column;gap:var(--space-1);padding:var(--space-3) var(--space-3);border-left:${attention ? "3px" : "2px"} solid ${signal};border-bottom:1px solid var(--border-faint);${
          attention
            ? `background:color-mix(in srgb,${signal} 8%,transparent);`
            : open
              ? "background:color-mix(in srgb,var(--surface-sunk) 42%,transparent);"
              : ""
        }`,
      )}
    >
      <div style={css("display:flex;align-items:center;gap:var(--space-2);")}>
        <span style={css(`width:16px;height:16px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;border-radius:2px;font-size:12px;font-weight:700;color:var(--surface-page);background:${cardTone};`)}>
          {name.charAt(0)}
        </span>
        <span style={css(`font-size:12px;font-weight:700;letter-spacing:0.1em;color:${cardTone};`)}>{name}</span>
        {role && role !== name ? (
          <span style={css("font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:var(--text-faint);")}>{role}</span>
        ) : null}
        <span style={css("flex:1;")} />
        {showClock && clockTime(primary.created_at) ? (
          <span style={css("font-size:12px;color:var(--text-faint);font-variant-numeric:tabular-nums;letter-spacing:0.04em;")}>{clockTime(primary.created_at)}</span>
        ) : null}
        {headerAction ? <div style={css("display:flex;align-items:center;")} onClick={stopClick}>{headerAction(group)}</div> : null}
        <span style={css("font-size:12px;color:var(--text-faint);letter-spacing:0.06em;")}>{turnNo}</span>
        <Badge variant="outline" className="h-5 rounded-sm px-1.5 font-mono text-[10px] font-normal uppercase tracking-[0.1em]" style={{ color: badge, borderColor: `color-mix(in srgb, ${badge} 40%, transparent)`, background: `color-mix(in srgb, ${badge} 8%, transparent)` }}>{type}</Badge>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-7 rounded-sm"
          aria-label={`${open ? "Collapse" : "Expand"} ${name} ${type}${turnNo ? ` ${turnNo}` : ""}`}
          aria-expanded={open}
          onClick={(event) => {
            event.stopPropagation();
            onToggle(turnKey);
          }}
        >
          {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
        </Button>
      </div>
      {open ? (
        <div style={css("display:flex;flex-direction:column;")}>
          {view ? (
            <>
              {view.reasoning.trim() ? (
                <Section label="reasoning" color={H.lav}>
                  <div style={sectionProse}>{view.reasoning}</div>
                  {view.expects.trim() ? (
                    <div style={css("margin-top:var(--space-2);font-size:13px;line-height:1.5;color:var(--text-muted);")}>
                      <span style={css("font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:var(--text-faint);margin-right:var(--space-2);")}>expecting</span>
                      {view.expects}
                    </div>
                  ) : null}
                </Section>
              ) : null}
              <Section label={view.tool ? "tool" : "action"} color={H.mint}>
                {view.tool ? (
                  <Badge variant="outline" className="h-6 max-w-full gap-2 rounded-sm px-2 py-1 font-mono text-xs font-normal text-[var(--status-ok)]">
                    <span aria-hidden="true" className="size-1.5 flex-none rounded-sm bg-[var(--status-ok)]" />
                    <span className="break-all">{view.tool}</span>
                  </Badge>
                ) : null}
                {view.args.length ? (
                  <div style={css("margin-top:var(--space-2);display:flex;flex-direction:column;gap:var(--space-1);")}>
                    {view.args.map(([k, v]) => (
                      <div key={k} style={argRowStyle}>
                        <span style={css("color:var(--text-muted);font-family:var(--font-mono);")}>{k}</span>
                        <div style={css("color:var(--text-primary);min-width:0;")}><StructuredData label={k} value={v} /></div>
                      </div>
                    ))}
                  </div>
                ) : null}
                {view.script.trim() ? (
                  <div style={css("margin-top:var(--space-2);border:1px solid var(--border-soft);overflow:hidden;")}>
                    <Suspense fallback={<pre style={codePreStyle}>{view.script}</pre>}>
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
                      <div key={m.id} style={css("margin-bottom:var(--space-2);")}>
                        {outText.trim() ? (
                          <pre style={css("margin:0 0 var(--space-2) 0;font-family:var(--font-mono);font-size:13px;line-height:1.55;color:var(--text-primary);white-space:pre-wrap;word-break:break-word;max-width:80ch;")}>{outText}</pre>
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
      ) : (
        <div
          style={css(
            "font-family:var(--font-sans,system-ui);font-size:13px;line-height:1.6;color:var(--text-primary);text-wrap:pretty;max-width:80ch;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;",
          )}
        >
          {headline}
        </div>
      )}
    </div>
  );
});

function LiveTurnAnnouncement({
  groups,
  resolvePersona,
  streamId,
}: {
  groups: readonly Message[][];
  resolvePersona: (m: Message) => Persona;
  streamId: string;
}): JSX.Element {
  const seen = useRef(new Set<string>());
  const activeStream = useRef(streamId);
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    if (activeStream.current !== streamId) {
      activeStream.current = streamId;
      seen.current = new Set<string>();
      setAnnouncement("");
    }
    const fresh = groups.filter((group) => group[0] && !seen.current.has(group[0].id));
    // The first non-empty render is history loaded from the server, not a live
    // addition. Later additions announce only the newest concise turn summary.
    const initialHistory = seen.current.size === 0;
    for (const group of groups) if (group[0]) seen.current.add(group[0].id);
    if (initialHistory || fresh.length === 0) return;
    const latest = fresh[0][0];
    const { name } = resolvePersona(latest);
    const type = turnType(latest.payload_kind || "text");
    const turn = typeof latest.at_turn === "number" ? ` turn ${latest.at_turn}` : "";
    setAnnouncement(`New ${name} ${type}${turn}.`);
  }, [groups, resolvePersona, streamId]);

  return <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>;
}

// The TURNS stream: one TurnRow per action card, one card open at a time.
export function TurnList({
  groups,
  openTurn,
  setOpenTurn,
  resolvePersona,
  showClock,
  headerAction,
  streamId = "investigation",
}: {
  groups: readonly Message[][];
  openTurn: string | null;
  setOpenTurn: Dispatch<SetStateAction<string | null>>;
  resolvePersona: (m: Message) => Persona;
  showClock: boolean;
  headerAction?: (group: readonly Message[]) => ReactNode;
  streamId?: string;
}): JSX.Element {
  // One handler for every row: a per-row closure would defeat TurnRow's memo.
  const onToggle = useCallback(
    (turnKey: string) => setOpenTurn((cur) => (cur === turnKey ? null : turnKey)),
    [setOpenTurn],
  );
  return (
    <>
      <LiveTurnAnnouncement groups={groups} resolvePersona={resolvePersona} streamId={streamId} />
      <div role="region" aria-label="Live investigation transcript">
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
              turnKey={key}
              onToggle={onToggle}
            />
          );
        })}
      </div>
    </>
  );
}
