import {
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type FormEvent,
} from "react";

import { ApiError } from "../../api/client";
import {
  useConfirmOperationAction,
  useInvokeOperation,
  useOperation,
  useRejectOperationAction,
  useSessionOperationAction,
  type OperationResult,
  type SessionOperationAction,
} from "../../api/operations";
import { apiErrDetail } from "../../api/parse";
import StructuredValue from "../pages/StructuredValue";
import { QueryState } from "../pages/admin/kit";
import OperationBinaryAttachments from "./OperationBinaryAttachments";
import {
  binaryFilesMatchPlaceholders,
  materializeOperationBinaries,
  operationArgumentsForEdit,
  operationBinaryPlaceholders,
  serializeOperationBinaries,
  type OperationBinaryFileMap,
} from "./operationBinary";
import {
  deliverConfirmedOperation,
  type BrowserOperationResult,
  type OperationStreamEvent,
} from "./operationDelivery";
import {
  collectOperationSecrets,
  operationSecretPlaceholders,
  operationSecretsMatchPlaceholders,
  restoreOperationSecrets,
  type OperationSecretMap,
} from "./operationSecrets";
import OperationDialogShell from "./OperationDialogShell";
import OperationExactValue from "./OperationExactValue";
import OperationResultView, { OperationStatusBadge } from "./OperationResultView";
import OperationSchemaForm, {
  OPERATION_SECURE_INPUT_HELP,
  validateOperationArguments,
} from "./OperationSchemaForm";

const MAX_VISIBLE_STREAM_EVENTS = 100;

export default function OperationActionDialog({
  sessionId,
  initialAction,
  files,
  onFilesChange,
  secrets,
  onSecretsChange,
  onReplaceAction,
  onClose,
  onOpenWizard,
}: {
  sessionId: string;
  initialAction: SessionOperationAction;
  files: OperationBinaryFileMap | undefined;
  onFilesChange: (actionId: string, files: OperationBinaryFileMap) => void;
  secrets: OperationSecretMap | undefined;
  onSecretsChange: (actionId: string, secrets: OperationSecretMap) => void;
  onReplaceAction: (action: SessionOperationAction, files: OperationBinaryFileMap, secrets: OperationSecretMap) => void;
  onClose: () => void;
  onOpenWizard: (wizardId: string) => void;
}): JSX.Element {
  const actionQ = useSessionOperationAction(sessionId, initialAction.id, initialAction);
  const action = actionQ.data ?? initialAction;
  const descriptorQ = useOperation(action.operation_id);
  const descriptor = descriptorQ.data;
  const confirm = useConfirmOperationAction(sessionId, action.id);
  const reject = useRejectOperationAction(sessionId, action.id);
  const freshInvocation = useInvokeOperation(sessionId, action.operation_id);
  const placeholders = operationBinaryPlaceholders(action.arguments);
  const secretPlaceholders = operationSecretPlaceholders(action.arguments);
  const currentFiles = files ?? {};
  const currentSecrets = secrets ?? {};
  const secureInputId = useId();
  const [freshProposalRequired, setFreshProposalRequired] = useState(
    placeholders.length > 0 && files === undefined,
  );
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editArguments, setEditArguments] = useState<Record<string, unknown>>({});
  const [showEditErrors, setShowEditErrors] = useState(false);
  const [replacementResult, setReplacementResult] = useState<OperationResult | null>(null);
  const [confirmationConflict, setConfirmationConflict] = useState(false);
  const [browserOutcome, setBrowserOutcome] = useState<BrowserOperationResult | null>(null);
  const [deliveryRunning, setDeliveryRunning] = useState(false);
  const [streamEvents, setStreamEvents] = useState<OperationStreamEvent[]>([]);
  const [streamEventCount, setStreamEventCount] = useState(0);
  const deliveryController = useRef<AbortController | null>(null);

  useEffect(() => () => deliveryController.current?.abort(), []);

  const filesMatch = binaryFilesMatchPlaceholders(action.arguments, currentFiles);
  const secretsMatch = operationSecretsMatchPlaceholders(action.arguments, currentSecrets);
  const currentProposalUsable = (placeholders.length === 0 || (!freshProposalRequired && filesMatch)) && secretsMatch;
  const busy = confirm.isPending || reject.isPending || freshInvocation.isPending || deliveryRunning;
  const canConfirm = (action.status === "pending" || action.status === "pending_approval") && currentProposalUsable;
  const canReject = action.status === "pending" || action.status === "pending_approval";
  const canEditArguments = canReject;
  const canPrepareReplacement = canEditArguments || action.status === "requires_ui" || action.status === "ready";
  const canDeliver = (action.status === "requires_ui" || action.status === "ready") && currentProposalUsable;
  const schemaConflict = Boolean(descriptor && descriptor.fingerprint !== action.fingerprint);

  const updateFiles = (next: OperationBinaryFileMap): void => {
    onFilesChange(action.id, next);
    setFreshProposalRequired(true);
    setBrowserOutcome(null);
  };

  const noteConflict = (): void => {
    setConfirmationConflict(true);
    void actionQ.refetch();
    void descriptorQ.refetch();
  };

  const invokeReplacement = (argumentsValue: Record<string, unknown>): void => {
    setMutationError(null);
    setReplacementResult(null);
    if (!descriptor) return;
    const revisedSecrets = collectOperationSecrets(descriptor.input_schema, argumentsValue);
    try {
      const serialized = serializeOperationBinaries(argumentsValue);
      freshInvocation.mutate(
        { arguments: serialized.arguments },
        {
          onSuccess: (response) => {
            if (response.action) {
              const actionSecrets = operationSecretsMatchPlaceholders(response.action.arguments, revisedSecrets)
                ? revisedSecrets
                : {};
              onReplaceAction(response.action, serialized.files, actionSecrets);
            } else {
              setReplacementResult(response.result);
              setEditArguments({});
              setEditing(false);
            }
            freshInvocation.reset();
          },
          onError: (error) => {
            if (error instanceof ApiError && error.status === 409) noteConflict();
            else setMutationError(apiErrDetail(error));
            freshInvocation.reset();
          },
        },
      );
    } catch (error) {
      setMutationError(error instanceof Error ? error.message : "The revised arguments could not be serialized.");
    }
  };

  const prepareFreshProposal = (): void => {
    setMutationError(null);
    try {
      invokeReplacement(materializeOperationBinaries(action.arguments, currentFiles, false));
    } catch (error) {
      setMutationError(error instanceof Error ? error.message : "Reattach every required file.");
    }
  };

  const submitEditedProposal = (event: FormEvent): void => {
    event.preventDefault();
    if (!descriptor || freshInvocation.isPending) return;
    const errors = validateOperationArguments(descriptor.input_schema, editArguments);
    setShowEditErrors(true);
    if (errors.length > 0) return;
    invokeReplacement(editArguments);
  };

  const startDelivery = (): void => {
    if (!descriptor || !("method" in descriptor.binding)) return;
    const controller = new AbortController();
    deliveryController.current = controller;
    setDeliveryRunning(true);
    setBrowserOutcome(null);
    setStreamEvents([]);
    setStreamEventCount(0);
    void deliverConfirmedOperation(descriptor, action, {
      signal: controller.signal,
      files: currentFiles,
      onEvent: (event) => {
        setStreamEventCount((count) => count + 1);
        setStreamEvents((events) => [...events.slice(-(MAX_VISIBLE_STREAM_EVENTS - 1)), event]);
      },
    }).then((outcome) => {
      setBrowserOutcome(outcome);
      setDeliveryRunning(false);
      deliveryController.current = null;
    });
  };

  const deliveryLabel = descriptor?.delivery === "upload" ? "start upload"
    : descriptor?.delivery === "download" ? "download file"
      : descriptor?.delivery === "stream" ? "open stream"
        : descriptor?.delivery === "task" ? "submit task"
          : "execute operation";
  const finishedNonRepeatableDelivery = Boolean(
    browserOutcome
    && (browserOutcome.status === "completed" || browserOutcome.status === "accepted")
    && descriptor?.delivery !== "download"
    && descriptor?.delivery !== "stream",
  );

  return (
    <OperationDialogShell title={action.label || action.operation_id} onClose={onClose} busy={busy} wide>
      <div className="operation-action">
        <section className="operation-summary">
          <div className="operation-summary__badges">
            <OperationStatusBadge status={action.status} />
            <span className={`operation-risk operation-risk--${action.risk}`}>{action.risk}</span>
            <span className="operation-chip">{action.delivery}</span>
          </div>
          <p>{action.summary}</p>
          <code>{action.operation_id}</code>
          <small>fingerprint: {action.fingerprint}</small>
        </section>

        <QueryState loading={actionQ.isFetching && !actionQ.data} error={actionQ.error} empty={false} emptyText="" />
        {schemaConflict ? (
          <div className="operation-error" role="alert">
            The catalog fingerprint changed. Confirmation will require a fresh proposal.
          </div>
        ) : null}

        <details className="operation-exact-arguments" open={placeholders.length > 0 || secretPlaceholders.length > 0}>
          <summary>exact server-stored arguments</summary>
          <OperationExactValue value={action.arguments} />
        </details>

        {secretPlaceholders.length > 0 && !editing && canReject ? (
          <section className="operation-secure-inputs" aria-label="Confirmation secrets">
            <h3>confirmation secrets</h3>
            <p>{OPERATION_SECURE_INPUT_HELP}</p>
            {!secretsMatch ? (
              <p role="status">Re-enter each secure value for this reloaded proposal. The stored salt and digest cannot be converted back to plaintext.</p>
            ) : null}
            {secretPlaceholders.map(({ path }, index) => {
              const inputId = `${secureInputId}-${index}`;
              return (
                <div className="operation-field" key={path}>
                  <label htmlFor={inputId}>secret {path}</label>
                  <input
                    id={inputId}
                    type="password"
                    autoComplete="off"
                    required
                    disabled={busy}
                    value={currentSecrets[path] ?? ""}
                    onChange={(event) => {
                      onSecretsChange(action.id, { ...currentSecrets, [path]: event.target.value });
                      setMutationError(null);
                      setConfirmationConflict(false);
                      confirm.reset();
                    }}
                  />
                  <small>{path}</small>
                </div>
              );
            })}
          </section>
        ) : null}

        {canEditArguments && !editing ? (
          <div className="operation-dialog__actions">
            <button
              type="button"
              className="chat-message__action"
              disabled={!descriptor || busy}
              onClick={() => {
                try {
                  setEditArguments(operationArgumentsForEdit(
                    restoreOperationSecrets(action.arguments, currentSecrets),
                    currentFiles,
                  ));
                  setShowEditErrors(false);
                  setMutationError(null);
                  setEditing(true);
                } catch (error) {
                  setMutationError(error instanceof Error ? error.message : "The arguments cannot be edited.");
                }
              }}
            >edit arguments</button>
          </div>
        ) : null}
        {canEditArguments ? (
          <QueryState loading={descriptorQ.isLoading} error={descriptorQ.error} empty={false} emptyText="" />
        ) : null}
        {editing && descriptor ? (
          <form noValidate className="operation-revision-form" onSubmit={submitEditedProposal}>
            <h3>revise arguments in a fresh proposal</h3>
            <p>The original action remains unchanged in session history.</p>
            <OperationSchemaForm
              root={descriptor.input_schema}
              value={editArguments}
              onChange={(next) => {
                setEditArguments(next);
                setMutationError(null);
              }}
              disabled={freshInvocation.isPending}
              showErrors={showEditErrors}
            />
            <div className="operation-dialog__actions">
              <button
                type="button"
                className="chat-message__action"
                disabled={freshInvocation.isPending}
                onClick={() => setEditing(false)}
              >cancel editing</button>
              <button
                type="submit"
                className="chat-message__action chat-message__action--confirm"
                disabled={freshInvocation.isPending}
              >{freshInvocation.isPending ? "preparing…" : "create revised proposal"}</button>
            </div>
          </form>
        ) : null}

        {placeholders.length > 0 && !editing && canPrepareReplacement ? (
          <OperationBinaryAttachments
            argumentsValue={action.arguments}
            files={currentFiles}
            onChange={updateFiles}
            disabled={busy}
          />
        ) : null}
        {placeholders.length > 0 && freshProposalRequired && !editing && canPrepareReplacement ? (
          <div className="operation-notice" role="status">
            Reattachment changes the approved file scope. Prepare and confirm a fresh durable proposal.
          </div>
        ) : null}
        {placeholders.length > 0 && (freshProposalRequired || !currentProposalUsable) && !editing && canPrepareReplacement ? (
          <div className="operation-dialog__actions">
            <button
              type="button"
              className="chat-message__action chat-message__action--confirm"
              disabled={!descriptor || busy}
              onClick={prepareFreshProposal}
            >{freshInvocation.isPending ? "preparing…" : "prepare fresh proposal"}</button>
          </div>
        ) : null}

        {mutationError ? <div className="operation-error" role="alert">{mutationError}</div> : null}
        {confirmationConflict || action.status === "conflict" ? (
          <div className="operation-error" role="alert">
            Operation conflict: the schema, catalog, or authorization changed. Request a fresh proposal; nothing was executed by this attempt.
          </div>
        ) : null}
        {reject.isError ? <div className="operation-error" role="alert">{apiErrDetail(reject.error)}</div> : null}

        {replacementResult ? (
          <section className="operation-invoke-response">
            <h3>revised invocation response</h3>
            <p>The original action remains unchanged in session history.</p>
            <OperationResultView result={replacementResult} />
          </section>
        ) : null}
        <OperationResultView result={action.result} error={action.error} />

        {!editing ? (
          <div className="operation-dialog__actions">
            {canReject ? (
              <button
                type="button"
                className="chat-message__action"
                disabled={busy}
                onClick={() => {
                  setMutationError(null);
                  reject.mutate(undefined, {
                    onSuccess: () => {
                      onSecretsChange(action.id, {});
                      reject.reset();
                    },
                    onError: (error) => setMutationError(apiErrDetail(error)),
                  });
                }}
              >{reject.isPending ? "rejecting…" : "reject proposal"}</button>
            ) : null}
            {canConfirm ? (
              <button
                type="button"
                className="chat-message__action chat-message__action--confirm"
                disabled={busy || schemaConflict}
                onClick={() => {
                  setMutationError(null);
                  setConfirmationConflict(false);
                  confirm.mutate({ secrets: currentSecrets }, {
                    onSuccess: (response) => {
                      if (response.result.status === "conflict") noteConflict();
                      if (response.result.status === "completed" || response.result.status === "accepted") {
                        onSecretsChange(action.id, {});
                      }
                      confirm.reset();
                    },
                    onError: (error) => {
                      if (error instanceof ApiError && error.status === 409) noteConflict();
                      else setMutationError(apiErrDetail(error));
                      confirm.reset();
                    },
                  });
                }}
              >{confirm.isPending ? "confirming…" : action.risk === "read" ? "confirm and run" : "confirm operation"}</button>
            ) : null}
          </div>
        ) : null}

        {action.status === "requires_ui" || action.status === "ready" ? (
          <section className="operation-delivery">
            <h3>browser delivery</h3>
            <p>
              Confirmation handed off this operation; it did not complete the
              upload, download, stream, or task. The outcome below is local to
              this browser request.
            </p>
            <QueryState loading={descriptorQ.isLoading} error={descriptorQ.error} empty={false} emptyText="" />
            {descriptor && "wizard_id" in descriptor.binding ? (
              <button
                type="button"
                className="chat-message__action chat-message__action--confirm"
                disabled={!canDeliver}
                onClick={() => onOpenWizard(descriptor.binding && "wizard_id" in descriptor.binding ? descriptor.binding.wizard_id : "")}
              >open operation wizard</button>
            ) : descriptor && "method" in descriptor.binding ? (
              <div className="operation-dialog__actions">
                <button
                  type="button"
                  className="chat-message__action chat-message__action--confirm"
                  disabled={!canDeliver || deliveryRunning || finishedNonRepeatableDelivery}
                  onClick={startDelivery}
                >{finishedNonRepeatableDelivery ? "browser request finished" : deliveryRunning ? "delivery in progress…" : deliveryLabel}</button>
                {deliveryRunning ? (
                  <button type="button" className="chat-message__action" onClick={() => deliveryController.current?.abort()}>
                    cancel browser delivery
                  </button>
                ) : null}
              </div>
            ) : descriptor ? (
              <div className="operation-error" role="alert">
                This operation does not expose a supported browser delivery binding. No delivery was started.
              </div>
            ) : null}
            {deliveryRunning && descriptor?.delivery === "stream" ? (
              <div role="status" aria-live="polite">stream live · {streamEventCount} event(s) received</div>
            ) : null}
            {streamEvents.length > 0 ? (
              <div className="operation-stream-events" aria-label="Stream events">
                {streamEventCount > streamEvents.length ? (
                  <p>Showing the latest {streamEvents.length} of {streamEventCount} received events.</p>
                ) : null}
                {streamEvents.map((event, index) => (
                  <article key={`${streamEventCount}-${index}`}>
                    <header>{event.event}{event.id ? ` · ${event.id}` : ""}</header>
                    <StructuredValue value={event.data} />
                  </article>
                ))}
              </div>
            ) : null}
            {browserOutcome ? <OperationResultView result={browserOutcome} /> : null}
          </section>
        ) : null}
      </div>
    </OperationDialogShell>
  );
}
