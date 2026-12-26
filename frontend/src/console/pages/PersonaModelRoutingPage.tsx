/**
 * PersonaModelRoutingPage -- bespoke admin window for per-persona sibling
 * model routing (#151, req 31).
 *
 * The platform routes every sibling branch through one shared turn dispatch
 * (`platform/agents/turn_runner.py`). By default every persona runs the same
 * base model. This window is the opt-in switch: map one or more of a module's
 * personas to a distinct model_role and their branches run a different base
 * model, turning the debate into real adversarial diversity.
 *
 * The persona list, the role tag, and the finite list of model_role options
 * per persona are ALL driven by the registry endpoint
 * `GET /platform/agents/persona-registry` -- no hard-coded persona list, no
 * hard-coded model_role fallbacks. The config value schema is nested:
 * `{module_id: {persona_voice: model_role}}` with the sentinel `"__global__"`
 * as the fallback bucket. A legacy flat value read as the __global__ bucket
 * is displayed as a fallback per matching per-module select; the first save
 * from the new page rewrites the value in nested per-module form.
 */

import { useEffect, useMemo, useState } from "react";
import type { ChangeEvent, CSSProperties, JSX } from "react";

import { ApiError } from "../../api/client";
import {
  parsePersonaMap,
  usePersonaRegistry,
  usePersonaRoutingConfig,
  useUpdatePersonaRouting,
} from "../../api/personaRouting";
import type { PersonaRegistryModule } from "../../api/personaRouting";
import type { WindowChromeProps } from "../contract";
import { css } from "../css";
import { Panel, QueryState } from "../ui";
import { ConsoleWindow } from "../window";

/* ------------------------------ constants -------------------------------- */

const H_WARN = "var(--status-warn)";
const GLOBAL_BUCKET = "__global__";
type NestedMap = Record<string, Record<string, string>>;

/* ------------------------------- styles ---------------------------------- */

const scroll: CSSProperties = css("flex:1;min-height:0;overflow:auto;");
const pad: CSSProperties = css("padding:var(--space-4);min-width:0;");
const stack: CSSProperties = css("display:flex;flex-direction:column;gap:var(--space-4);min-width:0;");
const prose: CSSProperties = css(
  "margin:0;max-width:var(--content-measure);font-family:var(--font-sans);font-size:var(--text-prose);line-height:var(--line-height-body);color:var(--text-muted);",
);
const inputStyle: CSSProperties = css(
  "background:var(--surface-sunk);border:1px solid var(--border-soft);border-radius:var(--radius-sm);color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body);line-height:var(--line-height-body);padding:var(--space-2) var(--space-3);min-width:0;min-height:var(--control-h);width:100%;",
);
const inputDisabled: CSSProperties = css(
  "background:var(--surface-chrome);border:1px solid var(--border-faint);border-radius:var(--radius-sm);color:var(--text-muted);font-family:var(--font-sans);font-size:var(--text-body);line-height:var(--line-height-body);padding:var(--space-2) var(--space-3);min-width:0;min-height:var(--control-h);width:100%;cursor:not-allowed;",
);
const btnPrimary: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-2) var(--space-4);border:1px solid var(--accent);border-radius:var(--radius-sm);background:var(--accent);color:var(--text-on-accent);font-family:var(--font-sans);font-size:var(--text-body);font-weight:var(--weight-semibold);cursor:pointer;",
);
const btnPrimaryDisabled: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-2) var(--space-4);border:1px solid var(--border-faint);border-radius:var(--radius-sm);background:transparent;color:var(--text-muted);font-family:var(--font-sans);font-size:var(--text-body);cursor:not-allowed;",
);
const btnGhost: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-2) var(--space-3);border:1px solid var(--border-soft);border-radius:var(--radius-sm);background:transparent;color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body);cursor:pointer;",
);
const chipOk: CSSProperties = css(
  "display:inline-flex;align-items:center;min-height:24px;padding:var(--space-1) var(--space-2);border:1px solid var(--status-ok);border-radius:var(--radius-sm);font-family:var(--font-sans);font-size:var(--text-body);line-height:var(--line-height-body);color:var(--status-ok);background:color-mix(in srgb,var(--status-ok) 10%,transparent);",
);
const chipFaint: CSSProperties = css(
  "display:inline-flex;align-items:center;min-height:24px;padding:var(--space-1) var(--space-2);border:1px solid var(--border-soft);border-radius:var(--radius-sm);font-family:var(--font-sans);font-size:var(--text-body);line-height:var(--line-height-body);color:var(--text-muted);background:transparent;",
);
const chipWarn: CSSProperties = css(
  `display:inline-flex;align-items:center;min-height:24px;padding:var(--space-1) var(--space-2);border:1px solid ${H_WARN};border-radius:var(--radius-sm);font-family:var(--font-sans);font-size:var(--text-body);line-height:var(--line-height-body);color:${H_WARN};background:color-mix(in srgb,${H_WARN} 12%,transparent);`,
);
const moduleHeader: CSSProperties = css(
  "display:flex;align-items:baseline;flex-wrap:wrap;gap:var(--space-2) var(--space-3);padding:var(--space-3) 0 var(--space-2);border-bottom:1px solid var(--border-soft);min-width:0;",
);
const moduleTitle: CSSProperties = css(
  "margin:0;font-family:var(--font-sans);font-size:var(--text-section);font-weight:var(--weight-semibold);line-height:var(--line-height-heading);color:var(--text-primary);text-wrap:balance;",
);
const moduleId: CSSProperties = css(
  "font-family:var(--font-mono);font-size:var(--text-meta);color:var(--text-muted);overflow-wrap:anywhere;",
);
const personaRow: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 14rem), 1fr))",
  gap: "var(--space-3)",
  alignItems: "center",
  padding: "var(--space-3) 0",
  borderBottom: "1px solid var(--border-faint)",
  minWidth: 0,
};
const personaName: CSSProperties = css(
  "font-family:var(--font-sans);font-size:var(--text-body);font-weight:var(--weight-semibold);color:var(--text-primary);overflow-wrap:anywhere;",
);
const roleTag: CSSProperties = css(
  "font-family:var(--font-sans);font-size:var(--text-body);line-height:var(--line-height-body);color:var(--text-muted);overflow-wrap:anywhere;",
);
const checkboxLabel: CSSProperties = css(
  "display:inline-flex;align-items:center;gap:var(--space-3);min-height:var(--control-h);font-family:var(--font-sans);font-size:var(--text-body);color:var(--text-primary);cursor:pointer;",
);
const actionRow: CSSProperties = css(
  "display:flex;flex-wrap:wrap;gap:var(--space-3);align-items:center;min-width:0;",
);
const metaText: CSSProperties = css(
  "font-family:var(--font-sans);font-size:var(--text-meta);line-height:var(--line-height-body);color:var(--text-muted);overflow-wrap:anywhere;",
);
const statusMeta: CSSProperties = css(
  "display:inline-flex;align-items:center;min-width:0;padding:0 var(--space-3);border-left:1px solid var(--border-soft);font-size:var(--text-meta);color:var(--text-muted);overflow-wrap:anywhere;",
);

/* ------------------------------ helpers ---------------------------------- */

function apiErrMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message || `HTTP ${err.status}`;
  if (err instanceof Error) return err.message;
  return String(err);
}

function cloneNested(map: NestedMap): NestedMap {
  const out: NestedMap = {};
  for (const [k, inner] of Object.entries(map)) out[k] = { ...inner };
  return out;
}

/** Resolve the current display value for one per-module persona select.
 *  Prefer a module-specific entry; fall back to the __global__ bucket
 *  (legacy flat migration path); return "" (the leading `-- default --`
 *  option) if neither is set OR the stored value is not in this module's
 *  bounded option list. */
function currentValue(
  drafts: NestedMap,
  moduleIdKey: string,
  voice: string,
  options: string[],
): string {
  const local = drafts[moduleIdKey]?.[voice];
  if (local && options.includes(local)) return local;
  const global = drafts[GLOBAL_BUCKET]?.[voice];
  if (global && options.includes(global)) return global;
  return "";
}

/** Build the nested map that will be persisted. Iterates the registry so
 *  only real (module_id, voice) pairs land in the payload; the __global__
 *  bucket from a legacy read is intentionally dropped, so the first save
 *  from this page rewrites a legacy flat value into per-module nested form. */
function buildForSave(drafts: NestedMap, registry: PersonaRegistryModule[]): NestedMap {
  const out: NestedMap = {};
  for (const mod of registry) {
    const bucket: Record<string, string> = {};
    for (const persona of mod.personas) {
      const value = (drafts[mod.module_id]?.[persona.voice] ?? "").trim();
      if (value !== "" && persona.task_type_options.includes(value)) {
        bucket[persona.voice] = value;
      }
    }
    if (Object.keys(bucket).length > 0) out[mod.module_id] = bucket;
  }
  return out;
}

function RoutingEditor(): JSX.Element {
  const cfg = usePersonaRoutingConfig();
  const reg = usePersonaRegistry();
  const mut = useUpdatePersonaRouting();

  const serverMap = useMemo<NestedMap>(
    () => parsePersonaMap(cfg.data?.effective_value),
    [cfg.data?.effective_value],
  );
  const registry = reg.data ?? [];

  // Local editable state, seeded from the parsed server map. `enabled` is
  // derived from the server map on load (non-empty = on) but is
  // operator-controlled thereafter.
  const [enabled, setEnabled] = useState(false);
  const [drafts, setDrafts] = useState<NestedMap>({});
  const [seeded, setSeeded] = useState(false);

  useEffect(() => {
    if (cfg.data === undefined || seeded) return;
    setEnabled(Object.keys(serverMap).length > 0);
    setDrafts(cloneNested(serverMap));
    setSeeded(true);
  }, [cfg.data, serverMap, seeded]);

  const setPersona = (moduleIdKey: string, voice: string, value: string): void => {
    setDrafts((d) => {
      const copy = cloneNested(d);
      const bucket = copy[moduleIdKey] ?? {};
      if (value === "") {
        delete bucket[voice];
      } else {
        bucket[voice] = value;
      }
      if (Object.keys(bucket).length === 0) {
        delete copy[moduleIdKey];
      } else {
        copy[moduleIdKey] = bucket;
      }
      return copy;
    });
  };

  const draftMap = useMemo<NestedMap>(
    () => (enabled ? buildForSave(drafts, registry) : {}),
    [enabled, drafts, registry],
  );

  const dirty = useMemo(
    () => JSON.stringify(draftMap) !== JSON.stringify(serverMap),
    [draftMap, serverMap],
  );
  const mappedCount = Object.values(draftMap).reduce(
    (n, bucket) => n + Object.keys(bucket).length,
    0,
  );
  const envOverride = cfg.data?.overridden_by_env ?? false;

  const save = (): void => {
    mut.mutate(draftMap);
  };
  const reset = (): void => {
    setEnabled(Object.keys(serverMap).length > 0);
    setDrafts(cloneNested(serverMap));
  };

  const loading = (cfg.isLoading && cfg.data === undefined) || (reg.isLoading && reg.data === undefined);
  const loadError = cfg.isError ? cfg.error : reg.isError ? reg.error : null;
  if (loading || loadError) {
    return (
      <Panel title="Persona model routing">
        <QueryState
          loading={loading}
          error={loadError}
          onRetry={() => {
            if (cfg.isError || cfg.data === undefined) void cfg.refetch();
            if (reg.isError || reg.data === undefined) void reg.refetch();
          }}
        />
      </Panel>
    );
  }

  return (
    <Panel
      title="Persona model routing"
      status={(
        <div style={actionRow}>
          {mappedCount > 0 ? (
            <span style={chipOk}>On: {mappedCount} mapped</span>
          ) : (
            <span style={chipFaint}>Off: homogeneous routing</span>
          )}
          {cfg.data ? (
            <span style={{ ...chipFaint, fontSize: "var(--text-meta)" }}>
              Source: {cfg.data.effective_source}
            </span>
          ) : null}
        </div>
      )}
    >
      <div style={stack}>
        <p style={prose}>
          Route a distinct base model per persona and module. With no personas mapped, every branch keeps the
          default model and existing behavior. Options are bounded to the task types each module&apos;s router can
          legally emit.
        </p>

        <label style={checkboxLabel}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setEnabled(e.target.checked)}
            style={css("width:20px;height:20px;flex:0 0 auto;accent-color:var(--accent);cursor:pointer;")}
          />
          Route a distinct base model per persona
        </label>

        {envOverride ? (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "var(--space-2)" }}>
            <span style={chipWarn}>Environment override</span>
            <p style={{ ...prose, fontSize: "var(--text-body)", margin: 0 }}>
              {cfg.data?.env_key} is set; the live value comes from the environment and edits here will not take
              effect until it is unset.
            </p>
          </div>
        ) : null}

        {registry.length === 0 ? (
          <QueryState
            empty
            emptyTitle="No modules registered"
            emptyText="No module persona routes are available. You can still save an empty map to turn routing off."
          />
        ) : registry.map((mod, moduleIndex) => {
          const headingId = `persona-module-${moduleIndex}`;
          return (
            <section key={mod.module_id} aria-labelledby={headingId} style={css("min-width:0;")}>
              <div style={moduleHeader}>
                <h3 id={headingId} style={moduleTitle}>{mod.module_label}</h3>
                <code style={moduleId}>{mod.module_id}</code>
              </div>
              {mod.personas.length === 0 ? (
                <QueryState
                  empty
                  emptyTitle="No operator-routable personas"
                  emptyText={`${mod.module_label} has no personas that can be routed from this page.`}
                />
              ) : mod.personas.map((persona, personaIndex) => {
                const options = persona.task_type_options;
                const value = currentValue(drafts, mod.module_id, persona.voice, options);
                const selectId = `persona-route-${moduleIndex}-${personaIndex}`;
                return (
                  <div key={persona.voice} style={personaRow}>
                    <label htmlFor={selectId} style={css("display:flex;flex-direction:column;gap:var(--space-1);min-width:0;cursor:pointer;")}>
                      <span style={personaName}>{persona.voice}</span>
                      <span style={roleTag}>{persona.role ?? "No registered role"}</span>
                    </label>
                    <select
                      id={selectId}
                      value={value}
                      disabled={!enabled}
                      onChange={(e: ChangeEvent<HTMLSelectElement>) =>
                        setPersona(mod.module_id, persona.voice, e.target.value)
                      }
                      style={enabled ? inputStyle : inputDisabled}
                    >
                      <option value="">Use module default</option>
                      {options.map((opt) => (
                        <option key={opt} value={opt}>{opt}</option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </section>
          );
        })}

        <p style={prose}>
          A model role is a task type the LLM client resolves through <code>llm_model_&#123;role&#125;</code>.
          Configure the underlying model for each role on the Config page in the <code>platform</code> namespace.
          Leaving a persona at “Use module default” keeps it on the module&apos;s base task type.
        </p>

        {mut.isError ? (
          <div role="alert" style={css(`font-family:var(--font-sans);font-size:var(--text-body);line-height:var(--line-height-body);color:${H_WARN};overflow-wrap:anywhere;`)}>
            Save failed: {apiErrMessage(mut.error)}
          </div>
        ) : null}
        {mut.isSuccess && !dirty ? (
          <div role="status" style={css("font-family:var(--font-sans);font-size:var(--text-body);color:var(--status-ok);")}>
            Saved: {mappedCount > 0 ? `${mappedCount} persona override${mappedCount === 1 ? "" : "s"} live` : "routing off"}
          </div>
        ) : null}

        <div style={actionRow}>
          <button
            className="ui-button"
            type="button"
            onClick={save}
            disabled={!dirty || mut.isPending}
            style={!dirty || mut.isPending ? btnPrimaryDisabled : btnPrimary}
          >
            {mut.isPending ? "Saving\u2026" : "Save routing"}
          </button>
          <button className="ui-button" type="button" onClick={reset} disabled={!dirty} style={btnGhost}>
            Reset
          </button>
          <code style={metaText}>PUT /config/platform/persona_model_role_map</code>
        </div>
      </div>
    </Panel>
  );
}

/* --------------------------------- page ---------------------------------- */

export default function PersonaModelRoutingPage(props: WindowChromeProps): JSX.Element {
  const { windowId, title, isFocused, onFocus, onBack, onMinimize, isFullscreen, onToggleFullscreen } = props;

  return (
    <ConsoleWindow
      id={windowId}
      kind="page"
      title={title}
      isFullscreen={isFullscreen}
      isFocused={isFocused}
      onFocus={onFocus}
      onClose={onBack}
      onMinimize={onMinimize}
      onToggleFullscreen={onToggleFullscreen}
      footerExtras={(
        <>
          <span style={{ ...statusMeta, background: "var(--status-ok)", color: "var(--text-on-accent)" }}>
            Admin
          </span>
          <span style={statusMeta}>Agents</span>
          <span style={statusMeta}>PersonaModelRouter</span>
          <span style={statusMeta}><code>platform.persona_model_role_map</code></span>
          <span style={{ flex: 1 }} />
        </>
      )}
    >
      <main style={scroll}>
        <div style={pad}>
          <RoutingEditor />
        </div>
      </main>
    </ConsoleWindow>
  );
}
