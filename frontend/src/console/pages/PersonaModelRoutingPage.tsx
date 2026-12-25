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
import type { JSX } from "react";

import { ApiError } from "../../api/client";
import {
  parsePersonaMap,
  usePersonaRegistry,
  usePersonaRoutingConfig,
  useUpdatePersonaRouting,
} from "../../api/personaRouting";
import type { PersonaRegistryModule } from "../../api/personaRouting";
import type { WindowChromeProps } from "../contract";
import { ConsoleWindow } from "../window";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";

/* ------------------------------ constants -------------------------------- */

const GLOBAL_BUCKET = "__global__";
type NestedMap = Record<string, Record<string, string>>;

/* ------------------------------- styles ---------------------------------- */

const panelBox = "flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-sm";
const panelTitle = "flex h-10 flex-none items-center gap-3 border-b border-border bg-muted/40 px-3 font-mono text-xs uppercase tracking-widest text-muted-foreground";
const dot = "size-2 flex-none rounded-sm bg-primary shadow-[0_0_6px_var(--primary)]";
const scroll = "min-h-0 flex-1 overflow-auto";
const pad = "px-4 py-3";
const stack = "flex flex-col gap-3";
const prose = "font-mono text-[13px] leading-relaxed text-muted-foreground";
const emptyNote = "flex flex-1 items-center justify-center p-5 text-center font-mono text-[13px] tracking-wide text-muted-foreground";
const moduleHeader = "flex items-baseline gap-3 border-b border-border px-0 pb-2 pt-4";
const moduleTitle = "font-mono text-xs uppercase tracking-wider text-foreground";
const moduleId = "font-mono text-xs tracking-wider text-muted-foreground";
const personaRow = "grid grid-cols-[minmax(150px,180px)_1fr] items-center gap-x-4 gap-y-3 border-b border-border px-0 py-2";
const personaName = "font-mono text-xs tracking-wide text-foreground";
const roleTag = "font-mono text-xs uppercase tracking-wider text-muted-foreground";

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

  if ((cfg.isLoading && cfg.data === undefined) || (reg.isLoading && reg.data === undefined)) {
    return (
      <div className={panelBox}>
        <div className={panelTitle}><span className={dot} /><span className="text-foreground">persona routing</span></div>
        <div className={`${emptyNote} gap-2`} role="status"><Spinner aria-label="Loading persona registry and config" /><span>loading persona registry &amp; config…</span></div>
      </div>
    );
  }
  if (cfg.isError) {
    return (
      <div className={panelBox}>
        <div className={panelTitle}><span className={dot} /><span className="text-foreground">persona routing</span></div>
        <Alert variant="destructive" className="m-4"><AlertTitle>could not load the config key</AlertTitle><AlertDescription>{apiErrMessage(cfg.error)}</AlertDescription><AlertAction><Button type="button" variant="outline" size="sm" onClick={() => void cfg.refetch()}>Retry config</Button></AlertAction></Alert>
      </div>
    );
  }
  if (reg.isError) {
    return (
      <div className={panelBox}>
        <div className={panelTitle}><span className={dot} /><span className="text-foreground">persona routing</span></div>
        <Alert variant="destructive" className="m-4"><AlertTitle>could not load the persona registry</AlertTitle><AlertDescription>{apiErrMessage(reg.error)}</AlertDescription><AlertAction><Button type="button" variant="outline" size="sm" onClick={() => void reg.refetch()}>Retry persona registry</Button></AlertAction></Alert>
      </div>
    );
  }

  return (
    <div className={panelBox}>
      <div className={panelTitle}>
        <span className={dot} />
        <span className="text-foreground">persona → model routing</span>
        <span className="flex-1" />
        {mappedCount > 0 ? (
          <Badge>on · {mappedCount} mapped</Badge>
        ) : (
          <Badge variant="outline">off · homogeneous</Badge>
        )}
        {cfg.data ? <Badge variant="secondary">src: {cfg.data.effective_source}</Badge> : null}
      </div>

      <div className={scroll}>
        <div className={`${pad} ${stack}`}>
          <p className={prose}>
            Route a distinct base model per persona, per module (#151). Homogeneous debate
            approximates self-consistency; distinct reasoners on distinct roles unlock cross-error
            rejection. This is <strong className="text-foreground">opt-in</strong>
            — with no personas mapped, every branch keeps the default model and behavior is
            unchanged. Options per persona are bounded to the task_types the module&apos;s router
            can legally emit.
          </p>

          <div className="flex items-center gap-2">
            <Checkbox
              id="persona-routing-enabled"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
            <Label htmlFor="persona-routing-enabled" className="font-mono text-xs">Route a distinct base model per persona</Label>
          </div>

          {envOverride ? (
            <Alert>
              <AlertTitle><Badge variant="destructive">env override</Badge></AlertTitle>
              <AlertDescription>
                {cfg.data?.env_key} is set; the live value comes from the environment and edits
                here will not take effect until it is unset.
              </AlertDescription>
            </Alert>
          ) : null}

          {registry.length === 0 ? (
            <Empty className="gap-0 border-0 p-3"><EmptyDescription>no modules registered</EmptyDescription></Empty>
          ) : (
            registry.map((mod) => (
              <section key={mod.module_id} className="flex flex-col">
                <div className={moduleHeader}>
                  <span className={moduleTitle}>{mod.module_label}</span>
                  <span className={moduleId}>{mod.module_id}</span>
                </div>
                {mod.personas.length === 0 ? (
                  <Empty className="gap-0 border-0 p-3"><EmptyDescription>no operator-routable personas</EmptyDescription></Empty>
                ) : (
                  mod.personas.map((persona) => {
                    const options = persona.task_type_options;
                    const value = currentValue(drafts, mod.module_id, persona.voice, options);
                    return (
                      <div key={persona.voice} className={personaRow}>
                        <div className="flex flex-col gap-1">
                          <span className={personaName}>{persona.voice}</span>
                          <span className={roleTag}>{persona.role ?? "—"}</span>
                        </div>
                        <Select
                          value={value || "__default__"}
                          disabled={!enabled}
                          onValueChange={(selected) => setPersona(mod.module_id, persona.voice, selected === null || selected === "__default__" ? "" : selected)}
                        >
                          <SelectTrigger className="w-full" aria-label={`${mod.module_label} ${persona.voice} model role`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__default__">-- default --</SelectItem>
                            {options.map((opt) => <SelectItem key={opt} value={opt}>{opt}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </div>
                    );
                  })
                )}
              </section>
            ))
          )}

          <p className="font-mono text-[13px] leading-relaxed text-muted-foreground">
            A model_role is a task_type the LLM client resolves through{" "}
            <code className="text-foreground">llm_model_&#123;role&#125;</code>. Wire
            the underlying model for each role on the Config page (namespace{" "}
            <code className="text-foreground">platform</code>). Leaving a persona at
            “-- default --” keeps it on the module&apos;s base task_type.
          </p>

          {mut.isError ? (
            <Alert variant="destructive"><AlertTitle>write failed</AlertTitle><AlertDescription>{apiErrMessage(mut.error)}</AlertDescription></Alert>
          ) : null}
          {mut.isSuccess && !dirty ? (
            <Alert><AlertDescription>saved · {mappedCount > 0 ? `${mappedCount} persona override(s) live` : "routing off"}</AlertDescription></Alert>
          ) : null}

          <div className="flex items-center gap-2">
            <Button type="button" onClick={save} disabled={!dirty || mut.isPending}>
              {mut.isPending ? "saving…" : "save routing"}
            </Button>
            <Button type="button" variant="outline" onClick={reset} disabled={!dirty}>
              reset
            </Button>
            <span className="flex-1" />
            <span className="font-mono text-[13px] uppercase tracking-wider text-muted-foreground">
              PUT /config/platform/persona_model_role_map
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/* --------------------------------- page ---------------------------------- */

export default function PersonaModelRoutingPage(props: WindowChromeProps): JSX.Element {
  const { windowId, title, isFocused, onFocus, onBack, onMinimize, isFullscreen, onToggleFullscreen } = props;

  const statusStrip = (
    <>
      <span className="flex items-center bg-primary px-3 font-bold tracking-widest text-primary-foreground">
        admin · agents
      </span>
      <span className="flex items-center px-3 tracking-wide text-muted-foreground normal-case">
        PersonaModelRouter · platform.persona_model_role_map
      </span>
      <span className="flex-1" />
    </>
  );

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
      footerExtras={statusStrip}
    >
      <header className="flex flex-none items-center gap-3 border-b border-border bg-muted/40 px-4 py-2 text-[13px] uppercase tracking-wider text-muted-foreground">
        <span className="size-2 rounded-sm bg-primary shadow-[0_0_7px_var(--primary)]" />
        <span className="font-heading font-normal tracking-widest text-foreground">
          admin · persona model routing
        </span>
        <span className="tracking-wide text-muted-foreground normal-case">
          per-module persona sibling model map — adversarial diversity (#151)
        </span>
      </header>

      <main className="flex min-h-0 flex-1 p-3">
        <RoutingEditor />
      </main>

    </ConsoleWindow>
  );
}
