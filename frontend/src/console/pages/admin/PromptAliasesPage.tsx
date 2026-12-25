/** Prompt alias console over /admin/prompts/aliases (god-tier admin): inspect
 * the alias pointers for a prompt key, repoint an alias at a registered
 * version (deploy / rollback), and diff the bodies of any two registered
 * versions line by line. */
import { useState } from "react";
import type { JSX } from "react";

import { usePromptAliases, usePromptBody, usePromptKeys, usePromptVersions, useSetPromptAlias } from "../../../api/admin";
import type { PromptVersion } from "../../../api/admin";
import type { ModulePageProps } from "../../contract";
import { Input } from "@/components/ui/input";
import { cn } from "cn";
import { toast } from "../../toast";
import { ActButton } from "../xray/actions";
import { AdminWindow, Field, KvGrid, QueryState, Section, SubmitButton, Table, fmtTime } from "./kit";

/** One row of a unified line diff between two prompt bodies. */
interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
}

/** Merge two bodies into a unified diff. A simple LCS over lines keeps the
 * implementation dependency-free; prompt bodies are small (a few hundred
 * lines at most), so the quadratic cost is irrelevant here. */
function diffBodies(a: string, b: string): DiffLine[] {
  const al = a.split("\n");
  const bl = b.split("\n");
  const n = al.length;
  const m = bl.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i][j] = al[i] === bl[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (al[i] === bl[j]) {
      out.push({ kind: "same", text: al[i] });
      i += 1;
      j += 1;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push({ kind: "del", text: al[i] });
      i += 1;
    } else {
      out.push({ kind: "add", text: bl[j] });
      j += 1;
    }
  }
  while (i < n) out.push({ kind: "del", text: al[i++] });
  while (j < m) out.push({ kind: "add", text: bl[j++] });
  return out;
}

const DIFF_TONES = {
  same: "text-muted-foreground",
  add: "bg-[color-mix(in_srgb,var(--status-ok)_8%,transparent)] text-[var(--status-ok-text)]",
  del: "bg-[color-mix(in_srgb,var(--status-warn)_8%,transparent)] text-[var(--status-warn-text)]",
} as const satisfies Record<DiffLine["kind"], string>;

function DiffView({ a, b }: { a: string; b: string }): JSX.Element {
  const rows = diffBodies(a, b);
  const changed = rows.filter((r) => r.kind !== "same").length;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="font-mono text-xs text-muted-foreground">
        {rows.length} lines · {changed} changed
      </span>
      <pre className="m-0 max-h-[420px] overflow-auto rounded-md border border-border bg-muted/30 p-2 font-mono text-sm">
        {rows.map((r, idx) => (
          <div key={idx} className={cn("whitespace-pre-wrap break-words", DIFF_TONES[r.kind])}>
            {r.kind === "add" ? "+ " : r.kind === "del" ? "- " : "  "}
            {r.text}
          </div>
        ))}
      </pre>
    </div>
  );
}

export default function PromptAliasesPage(props: ModulePageProps): JSX.Element {
  const keysQ = usePromptKeys();
  const [keyDraft, setKeyDraft] = useState("");
  const [key, setKey] = useState("");

  const aliasesQ = usePromptAliases(key);
  const versionsQ = usePromptVersions(key);

  const [aliasName, setAliasName] = useState("");
  const [aliasVersion, setAliasVersion] = useState("");
  const [aliasReason, setAliasReason] = useState("");
  const setAlias = useSetPromptAlias();

  const [diffA, setDiffA] = useState("");
  const [diffB, setDiffB] = useState("");
  const bodyA = usePromptBody(key, diffA);
  const bodyB = usePromptBody(key, diffB);

  const versionOptions = (versionsQ.data ?? []).map((v) => v.version);
  const canSet = key !== "" && aliasName.trim() !== "" && aliasVersion.trim() !== "";

  const versionColumns = [
    { label: "version", cell: (v: PromptVersion) => v.version },
    { label: "author", cell: (v: PromptVersion) => v.author },
    { label: "hash", cell: (v: PromptVersion) => v.content_hash.slice(0, 12) },
    { label: "notes", cell: (v: PromptVersion) => v.notes || "—" },
    { label: "registered", cell: (v: PromptVersion) => fmtTime(v.created_at) },
  ] as const;

  return (
    <AdminWindow page={props}>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setKey(keyDraft.trim());
          setDiffA("");
          setDiffB("");
        }}
      >
        <Input
          aria-label="prompt key"
          list="alias-keys"
          value={keyDraft}
          onChange={(e) => setKeyDraft(e.target.value)}
          placeholder="prompt key"
          className="w-[min(340px,100%)]"
        />
        <datalist id="alias-keys">
          {(keysQ.data ?? []).map((k) => (
            <option key={k.key} value={k.key} />
          ))}
        </datalist>
        <SubmitButton label="load" disabled={keyDraft.trim() === ""} />
      </form>
      <QueryState loading={keysQ.isLoading} error={keysQ.error} empty={false} emptyText="" onRetry={() => void keysQ.refetch()} />

      {key === "" ? (
        <div className="text-sm text-muted-foreground">Load a prompt key to inspect its aliases and versions.</div>
      ) : (
        <>
          <Section title={`aliases · ${key}`}>
            <QueryState loading={aliasesQ.isLoading} error={aliasesQ.error} empty={(aliasesQ.data ?? []).length === 0} emptyText="no aliases registered for this key" onRetry={() => void aliasesQ.refetch()} />
            {(aliasesQ.data ?? []).length > 0 ? (
              <KvGrid rows={(aliasesQ.data ?? []).map((a) => [a.alias, `v${a.version} · updated ${fmtTime(a.updated_at)}`] as const)} />
            ) : null}
          </Section>

          <Section title="set alias">
            <div className="grid gap-2 lg:grid-cols-3">
              <Field label="alias (e.g. production)">
                <Input value={aliasName} onChange={(e) => setAliasName(e.target.value)} maxLength={32} />
              </Field>
              <Field label="version">
                <Input list="alias-versions" value={aliasVersion} onChange={(e) => setAliasVersion(e.target.value)} maxLength={32} />
                <datalist id="alias-versions">
                  {versionOptions.map((v) => (
                    <option key={v} value={v} />
                  ))}
                </datalist>
              </Field>
              <Field label="reason">
                <Input value={aliasReason} onChange={(e) => setAliasReason(e.target.value)} maxLength={4096} />
              </Field>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex-1" />
              <ActButton
                label="set alias"
                tone="accent"
                pending={setAlias.isPending}
                disabled={!canSet}
                onClick={() =>
                  setAlias.mutate(
                    { key, alias: aliasName.trim(), version: aliasVersion.trim(), reason: aliasReason },
                    {
                      onSuccess: (a) => toast.success(`alias ${a.alias} → v${a.version}`),
                      onError: (e) => toast.fail("set alias", e),
                    },
                  )
                }
              />
            </div>
          </Section>

          <Section title="versions">
            <QueryState loading={versionsQ.isLoading} error={versionsQ.error} empty={(versionsQ.data ?? []).length === 0} emptyText="no versions registered for this key" onRetry={() => void versionsQ.refetch()} />
            {(versionsQ.data ?? []).length > 0 ? (
              <Table rows={versionsQ.data ?? []} columns={versionColumns} rowKey={(v) => v.version} />
            ) : null}
          </Section>

          <Section title="version diff">
            <div className="grid gap-2 md:grid-cols-2">
              <Field label="from version">
                <Input list="alias-versions" value={diffA} onChange={(e) => setDiffA(e.target.value)} placeholder="e.g. v1" />
              </Field>
              <Field label="to version">
                <Input list="alias-versions" value={diffB} onChange={(e) => setDiffB(e.target.value)} placeholder="e.g. v2" />
              </Field>
            </div>
            {diffA !== "" && diffB !== "" ? (
              <>
                <QueryState loading={bodyA.isLoading || bodyB.isLoading} error={bodyA.error ?? bodyB.error} empty={false} emptyText="" onRetry={() => { void bodyA.refetch(); void bodyB.refetch(); }} />
                {bodyA.data && bodyB.data ? <DiffView a={bodyA.data.body} b={bodyB.data.body} /> : null}
              </>
            ) : (
              <div className="text-sm text-muted-foreground">Pick two registered versions to diff their bodies.</div>
            )}
          </Section>
        </>
      )}
    </AdminWindow>
  );
}
