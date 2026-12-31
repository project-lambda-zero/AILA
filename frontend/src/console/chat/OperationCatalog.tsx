import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type JSX,
} from "react";
import { ArrowLeft, Search } from "lucide-react";

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ApiError } from "../../api/client";
import { apiErrDetail } from "../../api/parse";
import {
  useInvokeOperation,
  useOperation,
  useOperations,
  type OperationDescriptor,
  type OperationOrigin,
  type OperationSearchMode,
  type SessionOperationAction,
} from "../../api/operations";
import type { OperationInvocationResponse } from "../../api/sessions";
import { moduleLabel } from "../nav";
import OperationDialogShell from "./OperationDialogShell";
import {
  serializeOperationBinaries,
  type OperationBinaryFileMap,
} from "./operationBinary";
import {
  collectOperationSecrets,
  operationSecretsMatchPlaceholders,
  type OperationSecretMap,
} from "./operationSecrets";
import OperationResultView, { OperationErrorView, OperationRiskBadge, OperationStatusBadge } from "./OperationResultView";
import OperationSchemaForm, {
  initialOperationArguments,
  validateOperationArguments,
} from "./OperationSchemaForm";

const ORIGINS: OperationOrigin[] = ["module_action", "http", "tool", "mcp"];
const PAGE_SIZE = 100;

/** Render docstring-derived text as prose while preserving its actual content. */
export function humanizeOperationDescription(description: string): string {
  return description
    .replace(/\r\n?/g, "\n")
    .replace(/^([ \t]*)\.\.\s+([a-zA-Z][\w-]*)::[ \t]*/gm, (_match, indent: string, directive: string) => (
      `${indent}${directive.replace(/-/g, " ").replace(/^./, (letter) => letter.toUpperCase())}: `
    ))
    .replace(/^[ \t]*[-=~^"'+*#]{3,}[ \t]*$/gm, "")
    .replace(/:param(?:eter)?\s+([^:\n]+):/gi, "$1:")
    .replace(/:type\s+([^:\n]+):/gi, "$1 type:")
    .replace(/:(?:return|returns):/gi, "Returns:")
    .replace(/:raises?\s+([^:\n]+):/gi, "Raises $1:")
    .replace(/:rtype\s*:/gi, "Return type:")
    .replace(/`([^`\n]+?)\s*<([^<>\n]+)>`__?/g, "$1 ($2)")
    .replace(/:[a-zA-Z][\w:+.+-]*:`([^`\n]+)`/g, "$1")
    .replace(/``([^`\n]+)``/g, "$1")
    .replace(/`([^`\n]+)`__?/g, "$1")
    .replace(/::(?=\n|$)/g, ":")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function OperationInvoker({
  sessionId,
  ensureSession,
  operationId,
  onBack,
  onOpenAction,
}: {
  sessionId: string | null;
  ensureSession?: () => Promise<string>;
  operationId: string;
  onBack: () => void;
  onOpenAction: (action: SessionOperationAction, files: OperationBinaryFileMap, secrets: OperationSecretMap) => void;
}): JSX.Element {
  const descriptorQ = useOperation(operationId);
  if (descriptorQ.isLoading || descriptorQ.isError || !descriptorQ.data) {
    return (
      <div className="flex flex-col items-start gap-3">
        <Button type="button" variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft aria-hidden="true" />back to operations
        </Button>
        {descriptorQ.isLoading ? (
          <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner aria-hidden="true" />Loading operation descriptor…
          </div>
        ) : null}
        {descriptorQ.isError ? (
          <Alert variant="destructive">
            <AlertTitle>Operation descriptor unavailable</AlertTitle>
            <AlertDescription>{apiErrDetail(descriptorQ.error)}</AlertDescription>
            <AlertAction>
              <Button type="button" variant="outline" size="xs" onClick={() => void descriptorQ.refetch()}>
                retry operation descriptor
              </Button>
            </AlertAction>
          </Alert>
        ) : null}
      </div>
    );
  }
  return (
    <OperationArgumentForm
      key={descriptorQ.data.fingerprint}
      sessionId={sessionId}
      ensureSession={ensureSession}
      descriptor={descriptorQ.data}
      onBack={onBack}
      onOpenAction={onOpenAction}
    />
  );
}

function OperationArgumentForm({
  sessionId,
  ensureSession,
  descriptor,
  onBack,
  onOpenAction,
}: {
  sessionId: string | null;
  ensureSession?: () => Promise<string>;
  descriptor: OperationDescriptor;
  onBack: () => void;
  onOpenAction: (action: SessionOperationAction, files: OperationBinaryFileMap, secrets: OperationSecretMap) => void;
}): JSX.Element {
  const [argumentsValue, setArgumentsValue] = useState<Record<string, unknown>>(
    () => initialOperationArguments(descriptor.input_schema),
  );
  const [showErrors, setShowErrors] = useState(false);
  const [response, setResponse] = useState<OperationInvocationResponse | null>(null);
  const [preparingSession, setPreparingSession] = useState(false);
  const [sessionError, setSessionError] = useState<unknown>(null);
  const invoke = useInvokeOperation(sessionId, descriptor.operation_id);
  const busy = invoke.isPending || preparingSession;

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const errors = validateOperationArguments(descriptor.input_schema, argumentsValue);
    setShowErrors(true);
    if (errors.length > 0 || busy) return;
    setResponse(null);
    setSessionError(null);
    const secrets = collectOperationSecrets(descriptor.input_schema, argumentsValue);
    const serialized = serializeOperationBinaries(argumentsValue);
    let targetSessionId = sessionId;
    if (targetSessionId === null) {
      if (!ensureSession) {
        setSessionError(new Error("An operation session cannot be created by this surface."));
        return;
      }
      setPreparingSession(true);
      try {
        targetSessionId = await ensureSession();
      } catch (error) {
        setSessionError(error);
        return;
      } finally {
        setPreparingSession(false);
      }
    }
    invoke.mutate(
      { arguments: serialized.arguments, sessionId: targetSessionId },
      {
        onSuccess: (next) => {
          if (next.action) {
            const actionSecrets = operationSecretsMatchPlaceholders(next.action.arguments, secrets) ? secrets : {};
            onOpenAction(next.action, serialized.files, actionSecrets);
          } else setResponse(next);
          invoke.reset();
        },
      },
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Button type="button" variant="ghost" size="sm" className="self-start" onClick={onBack}>
        <ArrowLeft aria-hidden="true" />back to operations
      </Button>
      <Card size="sm">
        <CardHeader>
          <div className="flex flex-wrap items-center gap-1.5">
            <OperationRiskBadge risk={descriptor.risk} />
            <Badge variant="outline">{descriptor.origin}</Badge>
            <Badge variant="outline">{descriptor.delivery}</Badge>
          </div>
          <CardTitle>{descriptor.summary}</CardTitle>
          <CardDescription>{humanizeOperationDescription(descriptor.description || descriptor.summary)}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col items-start gap-2">
          <code className="max-w-full break-all text-xs text-muted-foreground">{descriptor.operation_id}</code>
          {descriptor.required_role ? <FieldDescription>required role: {descriptor.required_role}</FieldDescription> : null}
          {descriptor.grant_required ? <FieldDescription>personal ICUHUB grant and connection binding required</FieldDescription> : null}
          {(descriptor.capability_tags?.length ?? 0) > 0 ? (
            <div className="flex flex-wrap gap-1" aria-label="Operation capabilities">
              {descriptor.capability_tags?.map((capability) => <Badge key={capability} variant="secondary">{capability}</Badge>)}
            </div>
          ) : null}
          {descriptor.connection ? (
            <FieldDescription>
              connection: {descriptor.connection.display_name ?? descriptor.connection.slug} · {descriptor.connection.kind}
              {descriptor.connection.health_status ? ` · ${descriptor.connection.health_status}` : ""}
              {descriptor.connection.manifest_version ? ` · manifest ${descriptor.connection.manifest_version}` : ""}
            </FieldDescription>
          ) : null}
          {descriptor.examples.length > 0 ? (
            <Accordion keepMounted defaultValue={[]}>
              <AccordionItem value="examples" className="border-0">
                <AccordionTrigger className="py-1">intent examples</AccordionTrigger>
                <AccordionContent>
                  <ul className="ml-4 list-disc">{descriptor.examples.map((example) => <li key={example}>{example}</li>)}</ul>
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          ) : null}
        </CardContent>
      </Card>
      <form noValidate onSubmit={submit} className="flex min-w-0 flex-col gap-4">
        <OperationSchemaForm
          root={descriptor.input_schema}
          value={argumentsValue}
          onChange={(next) => {
            setArgumentsValue(next);
            setResponse(null);
            setSessionError(null);
          }}
          disabled={busy}
          showErrors={showErrors}
        />
        {sessionError !== null ? (
          <Alert variant="destructive"><AlertDescription>{apiErrDetail(sessionError)}</AlertDescription></Alert>
        ) : null}
        {invoke.isError ? (
          invoke.error instanceof ApiError && invoke.error.status === 409 ? (
            <OperationErrorView error={{
              kind: "conflict",
              message: "The operation schema, catalog, or authorization changed. Reload the descriptor and prepare a fresh proposal; nothing was executed.",
              retryable: false,
            }} />
          ) : <Alert variant="destructive"><AlertDescription>{apiErrDetail(invoke.error)}</AlertDescription></Alert>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>
            {preparingSession ? "creating session…" : invoke.isPending ? "preparing…" : descriptor.risk === "read" && descriptor.delivery === "json" ? "run read operation" : "prepare operation"}
          </Button>
        </div>
      </form>
      {response ? (
        <section aria-label="Operation invocation response" className="flex flex-col gap-2">
          <h3 className="text-xs font-medium uppercase text-muted-foreground">operation response</h3>
          {response.result.status === "awaiting_confirmation" ? <OperationStatusBadge status={response.result.status} /> : null}
          <OperationResultView result={response.result} />
        </section>
      ) : null}
    </div>
  );
}

export default function OperationCatalog({
  sessionId,
  ensureSession,
  onClose,
  onOpenAction,
}: {
  sessionId: string | null;
  ensureSession?: () => Promise<string>;
  onClose: () => void;
  onOpenAction: (action: SessionOperationAction, files: OperationBinaryFileMap, secrets: OperationSecretMap) => void;
}): JSX.Element {
  const [search, setSearch] = useState("");
  const [settledSearch, setSettledSearch] = useState("");
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettledSearch(search);
      setOffset(0);
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);
  const [moduleId, setModuleId] = useState("");
  const [origin, setOrigin] = useState<OperationOrigin | "">("");
  const [mode, setMode] = useState<OperationSearchMode>("lexical");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const operationsQ = useOperations({ query: settledSearch, moduleId, origin, mode, limit: PAGE_SIZE, offset });
  const queryData = operationsQ.data;
  const lastSuccessfulDataRef = useRef<typeof queryData>(undefined);
  if (queryData && !operationsQ.isError) lastSuccessfulDataRef.current = queryData;
  const data = queryData ?? (operationsQ.isError ? lastSuccessfulDataRef.current : undefined);
  const total = data?.total;
  useEffect(() => {
    if (total === undefined) return;
    const lastPageOffset = Math.floor(Math.max(total - 1, 0) / PAGE_SIZE) * PAGE_SIZE;
    if (offset > lastPageOffset) setOffset(lastPageOffset);
  }, [offset, total]);
  const moduleCounts = useMemo(
    () => Object.entries(data?.module_counts ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    [data?.module_counts],
  );
  const initialLoading = operationsQ.isPending && data === undefined;
  const searchStatus = initialLoading
    ? "Loading operation results…"
    : operationsQ.isFetching
      ? "Updating operation results…"
      : data
        ? `${data.items.length} shown · ${data.total} matching operations`
        : operationsQ.isError ? "operation catalog unavailable" : "Loading operation results…";

  return (
    <OperationDialogShell
      title={selectedId ? "operation arguments" : "operation catalog"}
      onClose={onClose}
      initialFocusRef={selectedId ? undefined : searchRef}
      wide
    >
      {selectedId ? (
        <OperationInvoker
          sessionId={sessionId}
          ensureSession={ensureSession}
          operationId={selectedId}
          onBack={() => setSelectedId(null)}
          onOpenAction={onOpenAction}
        />
      ) : (
        <div
          role="region"
          aria-label="Operation catalog"
          aria-busy={operationsQ.isFetching}
          className="flex min-w-0 flex-col gap-4"
        >
          <FieldGroup className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <Field>
              <FieldLabel htmlFor="operation-catalog-search">search operations</FieldLabel>
              <div className="relative">
                <Search aria-hidden="true" className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground" />
                <Input
                  id="operation-catalog-search"
                  ref={searchRef}
                  type="search"
                  value={search}
                  className="pl-8"
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="name, description, or example"
                />
              </div>
            </Field>
            <Field>
              <FieldLabel id="operation-catalog-module-label">module</FieldLabel>
              <Select value={moduleId} onValueChange={(value: string | null) => {
                setModuleId(value ?? "");
                setOffset(0);
              }}>
                <SelectTrigger aria-labelledby="operation-catalog-module-label" className="w-full">
                  <SelectValue>
                    {(value: string | null) => {
                      if (!value) return "all modules";
                      const count = data?.module_counts[value];
                      return count === undefined ? moduleLabel(value) : `${moduleLabel(value)} (${count})`;
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">all modules</SelectItem>
                  {moduleCounts.map(([id, count]) => (
                    <SelectItem key={id} value={id}>{moduleLabel(id)} ({count})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel id="operation-catalog-origin-label">origin</FieldLabel>
              <Select
                value={origin}
                onValueChange={(value: OperationOrigin | "" | null) => {
                  setOrigin(value ?? "");
                  setOffset(0);
                }}
              >
                <SelectTrigger aria-labelledby="operation-catalog-origin-label" className="w-full">
                  <SelectValue>
                    {(value: OperationOrigin | "" | null) => value ? `${value} (${data?.origin_counts[value] ?? 0})` : "all origins"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">all origins</SelectItem>
                  {ORIGINS.map((item) => (
                    <SelectItem key={item} value={item}>{item} ({data?.origin_counts[item] ?? 0})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel id="operation-catalog-mode-label">discovery</FieldLabel>
              <Select value={mode} onValueChange={(value: OperationSearchMode | null) => {
                setMode(value ?? "lexical");
                setOffset(0);
              }}>
                <SelectTrigger aria-labelledby="operation-catalog-mode-label" className="w-full">
                  <SelectValue>{(value: OperationSearchMode | null) => value ?? "lexical"}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="lexical">lexical</SelectItem>
                  <SelectItem value="semantic">semantic</SelectItem>
                  <SelectItem value="hybrid">hybrid</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </FieldGroup>
          <div role="status" aria-live="polite" aria-atomic="true" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {operationsQ.isFetching ? <Spinner aria-hidden="true" /> : null}
            <span>{searchStatus}</span>
            {data?.search_mode ? <Badge variant="outline">{data.search_mode}</Badge> : null}
            {data?.semantic_status && data.semantic_status !== "not_requested" ? (
              <Badge variant={data.semantic_status === "ready" ? "secondary" : "outline"}>
                semantic {data.semantic_status}{data.embedding_model ? ` · ${data.embedding_model}` : ""}
              </Badge>
            ) : null}
            {data?.catalog_complete === false ? <Badge variant="outline">partial catalog</Badge> : null}
          </div>
          {(data?.catalog_errors?.length ?? 0) > 0 ? (
            <Alert variant={data?.catalog_errors?.some((error) => error.kind === "unavailable") ? "destructive" : "default"}>
              <AlertTitle>Catalog health diagnostics</AlertTitle>
              <AlertDescription>
                <ul className="ml-4 list-disc">
                  {data?.catalog_errors?.map((error) => (
                    <li key={`${error.source}:${error.kind}`}><strong>{error.source}</strong> · {error.kind}: {error.message}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}
          {operationsQ.isError ? (
            <Alert variant="destructive">
              <AlertTitle>Operation catalog unavailable</AlertTitle>
              <AlertDescription>{apiErrDetail(operationsQ.error)}</AlertDescription>
              <AlertAction>
                <Button type="button" variant="outline" size="xs" onClick={() => void operationsQ.refetch()}>
                  retry operation search
                </Button>
              </AlertAction>
            </Alert>
          ) : null}
          {data && data.total === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>No operations found</EmptyTitle>
                <EmptyDescription>No operations match these filters.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : null}
          {data && data.items.length > 0 ? (
            <>
              <ul className="grid min-w-0 max-w-full gap-2 pr-0">
                {data.items.map((operation) => (
                  <li key={operation.operation_id} className="min-w-0 max-w-full">
                    <Card size="sm" className="min-w-0 max-w-full overflow-hidden">
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-auto min-w-0 w-full max-w-full flex-col items-stretch justify-start gap-2 whitespace-normal rounded-none p-3 text-left"
                        onClick={() => setSelectedId(operation.operation_id)}
                      >
                        <span className="flex min-w-0 items-start justify-between gap-2">
                          <strong className="min-w-0 break-words">{operation.summary}</strong>
                          <OperationRiskBadge risk={operation.risk} />
                        </span>
                        <span className="min-w-0 break-words text-muted-foreground">{humanizeOperationDescription(operation.description)}</span>
                        <span className="flex flex-wrap gap-2 text-xs uppercase text-muted-foreground">
                          <span>{operation.module_id ? moduleLabel(operation.module_id) : operation.server_id ?? "platform"}</span>
                          <span>{operation.origin}</span>
                          <span>{operation.delivery}</span>
                        </span>
                        {(operation.capability_tags?.length ?? 0) > 0 ? (
                          <span className="flex flex-wrap gap-1">
                            {operation.capability_tags?.map((capability) => <Badge key={capability} variant="outline" className="max-w-full whitespace-normal break-all">{capability}</Badge>)}
                          </span>
                        ) : null}
                        {operation.connection ? (
                          <span className="min-w-0 break-words text-xs text-muted-foreground">
                            {operation.connection.display_name ?? operation.connection.slug} · {operation.connection.kind}
                            {operation.connection.health_status ? ` · ${operation.connection.health_status}` : ""}
                          </span>
                        ) : null}
                        {(data.match_reasons?.[operation.operation_id]?.length ?? 0) > 0 ? (
                          <span className="min-w-0 break-words text-xs text-muted-foreground">matched: {data.match_reasons?.[operation.operation_id]?.join(" · ")}</span>
                        ) : null}
                      </Button>
                    </Card>
                  </li>
                ))}
              </ul>
              <nav aria-label="Operation pages" className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
                <span>Showing {offset + 1}–{offset + data.items.length} of {data.total} operations</span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label="previous operations page"
                    disabled={offset === 0 || operationsQ.isFetching}
                    onClick={() => setOffset((current) => Math.max(0, current - PAGE_SIZE))}
                  >
                    Previous
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label="next operations page"
                    disabled={data.next_offset === null || (data.next_offset === undefined && offset + PAGE_SIZE >= data.total) || operationsQ.isFetching}
                    onClick={() => setOffset(data.next_offset ?? offset + PAGE_SIZE)}
                  >
                    Next
                  </Button>
                </div>
              </nav>
            </>
          ) : null}
        </div>
      )}
    </OperationDialogShell>
  );
}
