import Editor, { loader, type OnMount } from "@monaco-editor/react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, FileCode2 } from "lucide-react";
import type { MarkerSeverity } from "monaco-editor/esm/vs/editor/editor.api.js";
import { useEffect, useMemo, useRef, useState, type JSX } from "react";

import { apiFetch } from "../../api/client";
import { apiErrDetail, asRecord, readBool, readNum, readRecordArray, readStr } from "../../api/parse";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { SastDiagnostic, SastDiagnosticLocation } from "./SastAuditResults";
import { SeverityBadge } from "./badges";
import { monaco } from "./monacoRuntime";
import "./SastCodeWorkbench.css";

loader.config({ monaco });

const markerOwner = "aila-sast-workbench";

interface SourceFileEntry {
  path: string;
  language: string;
  diagnosticCount: number;
}

interface SourceTree {
  files: SourceFileEntry[];
  complete: boolean;
}

interface SourceFile {
  path: string;
  content: string;
  language: string;
  totalLines: number;
  truncated: boolean;
}

interface TreeNode {
  name: string;
  path: string;
  children: Map<string, TreeNode>;
  file?: SourceFileEntry;
}

function parseTree(value: unknown): SourceTree {
  const row = asRecord(value);
  if (!row) return { files: [], complete: false };
  return {
    files: readRecordArray(row, "files").flatMap((entry) => {
      const path = readStr(entry, "path");
      if (!path) return [];
      return [{ path, language: readStr(entry, "language") ?? "plaintext", diagnosticCount: readNum(entry, "diagnostic_count") ?? 0 }];
    }),
    complete: readBool(row, "complete") ?? false,
  };
}

function parseSource(value: unknown): SourceFile | null {
  const row = asRecord(value);
  const path = row ? readStr(row, "path") : null;
  const content = row ? readStr(row, "content") : null;
  if (!row || !path || content === null) return null;
  return {
    path,
    content,
    language: readStr(row, "language") ?? "plaintext",
    totalLines: readNum(row, "total_lines") ?? content.split("\n").length,
    truncated: readBool(row, "truncated") ?? false,
  };
}

function buildTree(files: SourceFileEntry[]): TreeNode {
  const root: TreeNode = { name: "", path: "", children: new Map() };
  for (const file of files) {
    let parent = root;
    const parts = file.path.split("/");
    parts.forEach((part, index) => {
      const path = parts.slice(0, index + 1).join("/");
      let node = parent.children.get(part);
      if (!node) {
        node = { name: part, path, children: new Map() };
        parent.children.set(part, node);
      }
      if (index === parts.length - 1) node.file = file;
      parent = node;
    });
  }
  return root;
}

function nodeDiagnosticCount(node: TreeNode, diagnostics: SastDiagnostic[]): number {
  if (node.file) return diagnostics.filter((diagnostic) => diagnostic.path === node.file?.path).length;
  return [...node.children.values()].reduce((total, child) => total + nodeDiagnosticCount(child, diagnostics), 0);
}

function TreeNodes({ node, depth, diagnostics, expanded, onToggle, onOpen, selectedPath }: {
  node: TreeNode;
  depth: number;
  diagnostics: SastDiagnostic[];
  expanded: Set<string>;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
  selectedPath: string | null;
}): JSX.Element {
  const nodes = [...node.children.values()].sort((left, right) => Number(Boolean(right.children.size)) - Number(Boolean(left.children.size)) || left.name.localeCompare(right.name));
  return <>{nodes.map((child) => {
    const count = nodeDiagnosticCount(child, diagnostics);
    if (child.file) return <div key={child.path}>
      <Button
        type="button"
        variant="ghost"
        title={child.path}
        className="sast-workbench__file-button"
        data-selected={selectedPath === child.path}
        onClick={() => onOpen(child.path)}
        style={{ paddingLeft: 5 + depth * 13 }}
      >
        <FileCode2 className="sast-workbench__tree-icon" aria-hidden="true" />
        <span className="truncate">{child.name}</span>
        {count ? <Badge variant="destructive" className="sast-workbench__diagnostic-count">{count}</Badge> : null}
      </Button>
    </div>;
    const open = expanded.has(child.path);
    return <div key={child.path}>
      <Button type="button" variant="ghost" className="sast-workbench__file-button" aria-expanded={open} onClick={() => onToggle(child.path)} style={{ paddingLeft: 5 + depth * 13 }}>
        {open ? <ChevronDown className="sast-workbench__tree-icon" aria-hidden="true" /> : <ChevronRight className="sast-workbench__tree-icon" aria-hidden="true" />}
        <span className="truncate">{child.name}</span>
        {count ? <Badge variant="destructive" className="sast-workbench__diagnostic-count">{count}</Badge> : null}
      </Button>
      {open ? <TreeNodes node={child} depth={depth + 1} diagnostics={diagnostics} expanded={expanded} onToggle={onToggle} onOpen={onOpen} selectedPath={selectedPath} /> : null}
    </div>;
  })}</>;
}

function markerSeverity(monacoApi: typeof monaco, severity: string): MarkerSeverity {
  switch (severity.toLowerCase()) {
    case "critical":
    case "high":
      return monacoApi.MarkerSeverity.Error;
    case "medium":
      return monacoApi.MarkerSeverity.Warning;
    case "low":
      return monacoApi.MarkerSeverity.Info;
    default:
      return monacoApi.MarkerSeverity.Hint;
  }
}

function locationRange(diagnostic: SastDiagnostic | SastDiagnosticLocation) {
  if (diagnostic.lineStart === null) return null;
  const startLine = Math.max(1, diagnostic.lineStart);
  const endLine = Math.max(startLine, diagnostic.lineEnd ?? startLine);
  return {
    startLine,
    endLine,
    startColumn: Math.max(1, diagnostic.columnStart ?? 1),
    endColumn: Math.max(1, diagnostic.columnEnd ?? diagnostic.columnStart ?? 1),
  };
}

export default function SastCodeWorkbench({ targetId, auditId, diagnostics, onClose }: {
  targetId: string;
  auditId: string;
  diagnostics: SastDiagnostic[];
  onClose: () => void;
}): JSX.Element {
  const [selectedPath, setSelectedPath] = useState<string | null>(() => diagnostics.find((diagnostic) => diagnostic.path)?.path ?? null);
  const [selectedDiagnosticId, setSelectedDiagnosticId] = useState<string | null>(null);
  const [pendingLocation, setPendingLocation] = useState<{ id: string; path: string; location: SastDiagnostic | SastDiagnosticLocation } | null>(null);
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const monacoRef = useRef<typeof monaco | null>(null);
  const [editorReady, setEditorReady] = useState(0);

  const filesQ = useQuery({
    queryKey: ["sast-workbench", "files", auditId],
    queryFn: async () => parseTree(await apiFetch<unknown>(`/vr/targets/${encodeURIComponent(targetId)}/sast-audit-files?audit_id=${encodeURIComponent(auditId)}`)),
  });
  const sourceQ = useQuery({
    queryKey: ["sast-workbench", "source", auditId, selectedPath],
    queryFn: async () => parseSource(await apiFetch<unknown>(`/vr/targets/${encodeURIComponent(targetId)}/sast-audit-source?audit_id=${encodeURIComponent(auditId)}&path=${encodeURIComponent(selectedPath ?? "")}`)),
    enabled: selectedPath !== null,
  });

  const counts = useMemo(() => {
    const result = new Map<string, number>();
    for (const diagnostic of diagnostics) if (diagnostic.path) result.set(diagnostic.path, (result.get(diagnostic.path) ?? 0) + 1);
    return result;
  }, [diagnostics]);
  const files = useMemo(() => {
    const merged = new Map<string, SourceFileEntry>();
    for (const file of filesQ.data?.files ?? []) merged.set(file.path, { ...file, diagnosticCount: counts.get(file.path) ?? file.diagnosticCount });
    for (const [path, diagnosticCount] of counts) if (!merged.has(path)) merged.set(path, { path, language: "plaintext", diagnosticCount });
    return [...merged.values()].filter((file) => file.path.toLowerCase().includes(filter.trim().toLowerCase())).sort((left, right) => left.path.localeCompare(right.path));
  }, [counts, filesQ.data, filter]);
  const tree = useMemo(() => buildTree(files), [files]);
  const selectedDiagnostic = diagnostics.find((diagnostic) => diagnostic.id === selectedDiagnosticId) ?? null;
  const currentSource = sourceQ.data?.path === selectedPath ? sourceQ.data : null;
  const displayedLineCount = currentSource?.content
    ? currentSource.content.split("\n").length - (currentSource.content.endsWith("\n") ? 1 : 0)
    : 0;
  const modelPath = selectedPath ? `inmemory://sast-workbench/${auditId}/${selectedPath}` : `inmemory://sast-workbench/${auditId}/empty`;

  useEffect(() => {
    if (selectedPath === null && files.length) setSelectedPath(files[0].path);
  }, [files, selectedPath]);

  useEffect(() => {
    const editor = editorRef.current;
    const monacoApi = monacoRef.current;
    const model = editor?.getModel();
    if (!editor || !monacoApi || !model || !selectedPath || !currentSource) return;
    const markers = diagnostics.filter((diagnostic) => diagnostic.path === selectedPath).flatMap((diagnostic) => {
      const range = locationRange(diagnostic);
      if (!range || range.startLine > model.getLineCount()) return [];
      const endLine = Math.min(range.endLine, model.getLineCount());
      const startColumn = Math.min(range.startColumn, model.getLineMaxColumn(range.startLine));
      const requestedEndColumn = diagnostic.columnEnd === null && diagnostic.lineStart === endLine
        ? model.getLineMaxColumn(endLine)
        : range.endColumn;
      const endColumn = Math.min(requestedEndColumn, model.getLineMaxColumn(endLine));
      return [{
        severity: markerSeverity(monacoApi, diagnostic.severity),
        message: `${diagnostic.message} [${diagnostic.skillId}]`,
        startLineNumber: range.startLine,
        startColumn,
        endLineNumber: endLine,
        endColumn,
        code: diagnostic.skillId,
        source: "AILA SAST",
      }];
    });
    monacoApi.editor.setModelMarkers(model, markerOwner, markers);
    if (pendingLocation?.path === selectedPath) {
      const range = locationRange(pendingLocation.location);
      if (range) {
        const selection = { startLineNumber: range.startLine, startColumn: range.startColumn, endLineNumber: range.endLine, endColumn: range.endColumn };
        editor.revealRangeInCenter(selection);
        editor.setSelection(selection);
        editor.focus();
      }
      setPendingLocation(null);
    }
    return () => { monacoApi.editor.setModelMarkers(model, markerOwner, []); };
  }, [currentSource, diagnostics, editorReady, pendingLocation, selectedPath]);

  useEffect(() => () => {
    const monacoApi = monacoRef.current;
    if (!monacoApi) return;
    for (const model of monacoApi.editor.getModels()) {
      if (model.uri.toString().includes(`sast-workbench/${auditId}/`)) {
        monacoApi.editor.setModelMarkers(model, markerOwner, []);
        model.dispose();
      }
    }
  }, [auditId]);

  const openLocation = (diagnostic: SastDiagnostic, location: SastDiagnostic | SastDiagnosticLocation = diagnostic) => {
    setSelectedDiagnosticId(diagnostic.id);
    const path = location.path;
    if (!path || location.lineStart === null) return;
    setSelectedPath(path);
    setPendingLocation({ id: `${diagnostic.id}:${path}:${location.lineStart}`, path, location });
  };
  const cycleProblem = (direction: number) => {
    if (!diagnostics.length) return;
    const current = diagnostics.findIndex((diagnostic) => diagnostic.id === selectedDiagnosticId);
    const next = diagnostics[(current + direction + diagnostics.length) % diagnostics.length];
    openLocation(next);
  };
  const onMount: OnMount = (editor, monacoApi) => {
    editorRef.current = editor;
    monacoRef.current = monacoApi;
    setEditorReady((value) => value + 1);
  };

  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent
      showCloseButton={false}
      aria-label="SAST code workbench"
      aria-modal="true"
      className="sast-workbench"
    >
    <header className="sast-workbench__header">
      <DialogTitle className="sast-workbench__title uppercase">SAST code workbench</DialogTitle>
      <DialogDescription className="sast-workbench__metadata">{diagnostics.length} problems · {files.length} files</DialogDescription>
      <div className="sast-workbench__header-spacer" />
      <Button type="button" variant="outline" size="sm" className="[@media(pointer:coarse)]:min-h-11" onClick={() => cycleProblem(-1)} disabled={!diagnostics.length}>Previous problem</Button>
      <Button type="button" variant="outline" size="sm" className="[@media(pointer:coarse)]:min-h-11" onClick={() => cycleProblem(1)} disabled={!diagnostics.length}>Next problem</Button>
      <DialogClose render={<Button type="button" variant="outline" size="sm" className="[@media(pointer:coarse)]:min-h-11" />}>Close</DialogClose>
    </header>
    <div className="sast-workbench__layout">
      <aside className="sast-workbench__explorer">
        <div className="sast-workbench__explorer-header">
          <div className="sast-workbench__metadata sast-workbench__section-label">EXPLORER</div>
          <Input aria-label="Filter repository files" className="h-8 min-h-8 w-full [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-h-11" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter files" />
          {filesQ.data && !filesQ.data.complete ? <div className="sast-workbench__metadata sast-workbench__explorer-note">Evidence files only; full repository tree is unavailable on the API host.</div> : null}
        </div>
        <div className="sast-workbench__tree">
          {filesQ.isPending ? <div className="sast-workbench__muted flex items-center gap-2" role="status"><Spinner aria-label="Loading repository" /><span>Loading repository...</span></div> : null}
          {filesQ.isError ? <Alert variant="destructive" className="m-2"><AlertDescription>{apiErrDetail(filesQ.error)}</AlertDescription></Alert> : null}
          <TreeNodes node={tree} depth={0} diagnostics={diagnostics} expanded={expanded} selectedPath={selectedPath} onOpen={(path) => { setSelectedPath(path); setSelectedDiagnosticId(null); }} onToggle={(path) => setExpanded((current) => { const next = new Set(current); if (next.has(path)) next.delete(path); else next.add(path); return next; })} />
          {!filesQ.isPending && !files.length ? <Empty className="sast-workbench__muted gap-0 border-0 p-3"><EmptyDescription>No source files match.</EmptyDescription></Empty> : null}
        </div>
      </aside>
      <main className="sast-workbench__main">
        <section className="sast-workbench__editor-pane">
          <div className="sast-workbench__editor-location">
            <span className="sast-workbench__path">{selectedPath?.split("/").join(" › ") ?? "Select a file"}</span>
            {currentSource?.truncated ? <span className="sast-workbench__truncated">Truncated · showing first {displayedLineCount}{currentSource.totalLines > displayedLineCount ? ` of ${currentSource.totalLines}` : ""} lines</span> : null}
          </div>
          <div className="sast-workbench__editor-host">
            {sourceQ.isPending && selectedPath ? <div className="sast-workbench__muted sast-workbench__source-loading flex items-center gap-2" role="status"><Spinner aria-label="Loading source" /><span>Loading source...</span></div> : null}
            {sourceQ.isError ? <Alert variant="destructive" className="sast-workbench__source-error"><AlertDescription>{apiErrDetail(sourceQ.error)}</AlertDescription></Alert> : null}
            <Editor
              path={modelPath}
              language={currentSource?.language ?? "plaintext"}
              value={currentSource?.content ?? ""}
              theme="vs-dark"
              onMount={onMount}
              options={{ readOnly: true, domReadOnly: true, renderValidationDecorations: "on", minimap: { enabled: true }, fontSize: 13, fontFamily: "var(--font-mono)", lineNumbers: "on", scrollBeyondLastLine: false, renderLineHighlight: "all", folding: true, wordWrap: "off", automaticLayout: true, overviewRulerLanes: 3, scrollbar: { vertical: "auto", horizontal: "auto" } }}
            />
          </div>
        </section>
        <section className="sast-workbench__results">
          <div className="sast-workbench__problems">
            <div className="sast-workbench__metadata sast-workbench__problems-heading">PROBLEMS ({diagnostics.length})</div>
            {diagnostics.map((diagnostic) => <Button
              key={diagnostic.id}
              type="button"
              variant="ghost"
              className="sast-workbench__file-button sast-workbench__problem"
              data-selected={selectedDiagnosticId === diagnostic.id}
              onClick={() => openLocation(diagnostic)}
            >
              <SeverityBadge value={diagnostic.severity} />
              <span>{diagnostic.message}</span>
              <span className="sast-workbench__problem-meta">{diagnostic.path ?? "No source location"}{diagnostic.lineStart !== null ? `:${diagnostic.lineStart}` : ""} · {diagnostic.skillId} · {diagnostic.severity}</span>
            </Button>)}
            {!diagnostics.length ? <Empty className="sast-workbench__muted gap-0 border-0 p-3"><EmptyDescription>No diagnostics have been emitted by the detector outcomes.</EmptyDescription></Empty> : null}
          </div>
          <div className="sast-workbench__details">
            {selectedDiagnostic ? <>
              <strong>{selectedDiagnostic.message}</strong>
              <div className="sast-workbench__metadata sast-workbench__detail-meta">{selectedDiagnostic.severity} · {selectedDiagnostic.confidence ?? "unrated confidence"} · {selectedDiagnostic.skillId}</div>
              <p className="sast-workbench__description">{selectedDiagnostic.description || "No additional explanation was persisted."}</p>
              <div className="sast-workbench__metadata">Investigation {selectedDiagnostic.investigationId}<br />Outcome {selectedDiagnostic.outcomeId}</div>
              {selectedDiagnostic.relatedLocations.length ? <div className="sast-workbench__related"><div className="sast-workbench__metadata sast-workbench__related-heading">RELATED LOCATIONS</div>{selectedDiagnostic.relatedLocations.map((location, index) => <Button key={`${location.path}:${location.lineStart}:${index}`} type="button" variant="link" className="sast-workbench__file-button sast-workbench__related-link" onClick={() => openLocation(selectedDiagnostic, location)}>{location.path ?? "No source location"}{location.lineStart !== null ? `:${location.lineStart}` : ""}</Button>)}</div> : null}
              {!selectedDiagnostic.path || selectedDiagnostic.lineStart === null ? <p className="sast-workbench__warning">This finding has no verified source coordinate. No marker or navigation target was invented.</p> : null}
            </> : <p className="sast-workbench__muted">Select a problem to inspect its explanation, provenance, and related locations.</p>}
          </div>
        </section>
      </main>
    </div>
    </DialogContent>
  </Dialog>;
}
