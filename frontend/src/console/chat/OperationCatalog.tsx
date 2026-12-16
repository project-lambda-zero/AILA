import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type JSX,
} from "react";

import { ApiError } from "../../api/client";
import { apiErrDetail } from "../../api/parse";
import {
  useInvokeOperation,
  useOperation,
  useOperations,
  type OperationDescriptor,
  type OperationOrigin,
  type SessionOperationAction,
} from "../../api/operations";
import type { OperationInvocationResponse } from "../../api/sessions";
import { QueryState } from "../pages/admin/kit";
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
import OperationResultView, { OperationErrorView, OperationStatusBadge } from "./OperationResultView";
import OperationSchemaForm, {
  initialOperationArguments,
  validateOperationArguments,
} from "./OperationSchemaForm";

const ORIGINS: OperationOrigin[] = ["module_action", "http", "tool", "mcp"];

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
      <div className="operation-catalog__detail">
        <button type="button" className="operation-link-button" onClick={onBack}>back to operations</button>
        <QueryState loading={descriptorQ.isLoading} error={descriptorQ.error} empty={false} emptyText="" />
        {descriptorQ.isError ? (
          <button type="button" className="operation-link-button" onClick={() => void descriptorQ.refetch()}>retry operation descriptor</button>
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
    <div className="operation-catalog__detail">
      <button type="button" className="operation-link-button" onClick={onBack}>back to operations</button>
      <section className="operation-summary">
        <div className="operation-summary__badges">
          <span className={`operation-risk operation-risk--${descriptor.risk}`}>{descriptor.risk}</span>
          <span className="operation-chip">{descriptor.origin}</span>
          <span className="operation-chip">{descriptor.delivery}</span>
        </div>
        <p>{descriptor.description || descriptor.summary}</p>
        <code>{descriptor.operation_id}</code>
        {descriptor.required_role ? <small>required role: {descriptor.required_role}</small> : null}
        {descriptor.grant_required ? <small>personal ICUHUB grant and connection binding required</small> : null}
        {descriptor.examples.length > 0 ? (
          <details><summary>examples</summary><ul>{descriptor.examples.map((example) => <li key={example}>{example}</li>)}</ul></details>
        ) : null}
      </section>
      <form noValidate onSubmit={submit} className="operation-invoke-form">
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
        {sessionError !== null ? <div className="operation-error" role="alert">{apiErrDetail(sessionError)}</div> : null}
        {invoke.isError ? (
          invoke.error instanceof ApiError && invoke.error.status === 409 ? (
            <OperationErrorView error={{
              kind: "conflict",
              message: "The operation schema, catalog, or authorization changed. Reload the descriptor and prepare a fresh proposal; nothing was executed.",
              retryable: false,
            }} />
          ) : <div className="operation-error" role="alert">{apiErrDetail(invoke.error)}</div>
        ) : null}
        <div className="operation-dialog__actions">
          <button type="submit" className="chat-message__action chat-message__action--confirm" disabled={busy}>
            {preparingSession ? "creating session…" : invoke.isPending ? "preparing…" : descriptor.risk === "read" && descriptor.delivery === "json" ? "run read operation" : "prepare operation"}
          </button>
        </div>
      </form>
      {response ? (
        <div className="operation-invoke-response">
          <h3>operation response</h3>
          {response.result.status === "awaiting_confirmation" ? <OperationStatusBadge status={response.result.status} /> : null}
          <OperationResultView result={response.result} />
        </div>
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
  useEffect(() => {
    const timer = setTimeout(() => setSettledSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const [moduleId, setModuleId] = useState("");
  const [origin, setOrigin] = useState<OperationOrigin | "">("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const operationsQ = useOperations({ query: settledSearch, moduleId, origin, limit: 100 });
  const data = operationsQ.data;
  const moduleCounts = useMemo(
    () => Object.entries(data?.module_counts ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    [data?.module_counts],
  );
  const initialDiscovery = search === "" && settledSearch === "" && moduleId === "" && origin === "";
  const searchStatus = operationsQ.isFetching
    ? initialDiscovery ? "discovering operations" : "searching operations"
    : data
      ? `${data.items.length} shown · ${data.total} matching operations`
      : operationsQ.isError ? "operation catalog unavailable" : "discovering operations";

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
        <div className="operation-catalog" aria-busy={operationsQ.isFetching}>
          <div className="operation-catalog__filters">
            <label>
              <span>search operations</span>
              <input
                ref={searchRef}
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="name, description, or example"
              />
            </label>
            <label>
              <span>module</span>
              <select value={moduleId} onChange={(event) => setModuleId(event.target.value)}>
                <option value="">all modules</option>
                {moduleCounts.map(([id, count]) => <option key={id} value={id}>{moduleLabel(id)} ({count})</option>)}
              </select>
            </label>
            <label>
              <span>origin</span>
              <select value={origin} onChange={(event) => setOrigin(event.target.value as OperationOrigin | "")}>
                <option value="">all origins</option>
                {ORIGINS.map((item) => <option key={item} value={item}>{item} ({data?.origin_counts[item] ?? 0})</option>)}
              </select>
            </label>
          </div>
          <div className="operation-catalog__count" role="status" aria-live="polite" aria-atomic="true">
            {searchStatus}
          </div>
          <QueryState
            loading={operationsQ.isLoading && !data}
            error={operationsQ.error}
            empty={Boolean(data && data.items.length === 0)}
            emptyText="No operations match these filters."
          />
          {operationsQ.isError ? (
            <button type="button" className="operation-link-button" onClick={() => void operationsQ.refetch()}>retry operation search</button>
          ) : null}
          {data && data.items.length > 0 ? (
            <ul className="operation-catalog__list">
              {data.items.map((operation) => (
                <li key={operation.operation_id}>
                  <button type="button" onClick={() => setSelectedId(operation.operation_id)}>
                    <span className="operation-catalog__item-head">
                      <strong>{operation.summary}</strong>
                      <span className={`operation-risk operation-risk--${operation.risk}`}>{operation.risk}</span>
                    </span>
                    <span className="operation-catalog__item-description">{operation.description}</span>
                    <span className="operation-catalog__item-meta">
                      <span>{operation.module_id ? moduleLabel(operation.module_id) : operation.server_id ?? "platform"}</span>
                      <span>{operation.origin}</span>
                      <span>{operation.delivery}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </OperationDialogShell>
  );
}
