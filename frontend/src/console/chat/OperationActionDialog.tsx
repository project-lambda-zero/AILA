import {
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type FormEvent,
} from "react";

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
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
import OperationResultView, { OperationRiskBadge, OperationStatusBadge } from "./OperationResultView";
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
      <div className="flex min-w-0 flex-col gap-4">
        <Card size="sm">
          <CardHeader>
            <div className="flex flex-wrap items-center gap-1.5">
              <OperationStatusBadge status={action.status} />
              <OperationRiskBadge risk={action.risk} />
              <Badge variant="outline">{action.delivery}</Badge>
            </div>
            <CardTitle>{action.summary}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col items-start gap-2">
            <code className="max-w-full break-all text-xs text-muted-foreground">{action.operation_id}</code>
            <CardDescription>fingerprint: {action.fingerprint}</CardDescription>
          </CardContent>
        </Card>

        {actionQ.isFetching && !actionQ.data ? (
          <div role="status" className="flex items-center gap-2 text-muted-foreground"><Spinner aria-hidden="true" />Refreshing operation action…</div>
        ) : null}
        {actionQ.error ? <Alert variant="destructive"><AlertDescription>{apiErrDetail(actionQ.error)}</AlertDescription></Alert> : null}
        {schemaConflict ? (
          <Alert variant="destructive">
            <AlertDescription>The catalog fingerprint changed. Confirmation will require a fresh proposal.</AlertDescription>
          </Alert>
        ) : null}

        <Accordion keepMounted defaultValue={placeholders.length > 0 || secretPlaceholders.length > 0 ? ["arguments"] : []}>
          <AccordionItem value="arguments" className="border-0">
            <AccordionTrigger>exact server-stored arguments</AccordionTrigger>
            <AccordionContent className="rounded-lg bg-muted/40 p-3">
              <OperationExactValue value={action.arguments} />
            </AccordionContent>
          </AccordionItem>
        </Accordion>

        {secretPlaceholders.length > 0 && !editing && canReject ? (
          <Card size="sm" role="region" aria-label="Confirmation secrets">
            <CardHeader>
              <CardTitle>confirmation secrets</CardTitle>
              <CardDescription>{OPERATION_SECURE_INPUT_HELP}</CardDescription>
            </CardHeader>
            <CardContent>
              {!secretsMatch ? (
                <Alert role="status" className="mb-3">
                  <AlertDescription>Re-enter each secure value for this reloaded proposal. The stored salt and digest cannot be converted back to plaintext.</AlertDescription>
                </Alert>
              ) : null}
              <FieldGroup>
                {secretPlaceholders.map(({ path }, index) => {
                  const inputId = `${secureInputId}-${index}`;
                  return (
                    <Field key={path}>
                      <FieldLabel htmlFor={inputId}>secret {path}</FieldLabel>
                      <Input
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
                      <FieldDescription className="break-all">{path}</FieldDescription>
                    </Field>
                  );
                })}
              </FieldGroup>
            </CardContent>
          </Card>
        ) : null}

        {canEditArguments && !editing ? (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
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
            >edit arguments</Button>
          </div>
        ) : null}
        {canEditArguments && descriptorQ.isLoading ? (
          <div role="status" className="flex items-center gap-2 text-muted-foreground"><Spinner aria-hidden="true" />Loading operation descriptor…</div>
        ) : null}
        {canEditArguments && descriptorQ.error ? (
          <Alert variant="destructive"><AlertDescription>{apiErrDetail(descriptorQ.error)}</AlertDescription></Alert>
        ) : null}
        {editing && descriptor ? (
          <form noValidate className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3" onSubmit={submitEditedProposal}>
            <div>
              <h3 className="font-medium">revise arguments in a fresh proposal</h3>
              <p className="text-sm text-muted-foreground">The original action remains unchanged in session history.</p>
            </div>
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
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={freshInvocation.isPending}
                onClick={() => setEditing(false)}
              >cancel editing</Button>
              <Button
                type="submit"
                disabled={freshInvocation.isPending}
              >{freshInvocation.isPending ? "preparing…" : "create revised proposal"}</Button>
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
          <Alert role="status">
            <AlertDescription>Reattachment changes the approved file scope. Prepare and confirm a fresh durable proposal.</AlertDescription>
          </Alert>
        ) : null}
        {placeholders.length > 0 && (freshProposalRequired || !currentProposalUsable) && !editing && canPrepareReplacement ? (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={!descriptor || busy}
              onClick={prepareFreshProposal}
            >{freshInvocation.isPending ? "preparing…" : "prepare fresh proposal"}</Button>
          </div>
        ) : null}

        {mutationError ? <Alert variant="destructive"><AlertDescription>{mutationError}</AlertDescription></Alert> : null}
        {confirmationConflict || action.status === "conflict" ? (
          <Alert variant="destructive">
            <AlertDescription>Operation conflict: the schema, catalog, or authorization changed. Request a fresh proposal; nothing was executed by this attempt.</AlertDescription>
          </Alert>
        ) : null}
        {reject.isError ? <Alert variant="destructive"><AlertDescription>{apiErrDetail(reject.error)}</AlertDescription></Alert> : null}

        {replacementResult ? (
          <section aria-label="Revised invocation response" className="flex flex-col gap-2">
            <h3 className="text-xs font-medium uppercase text-muted-foreground">revised invocation response</h3>
            <p className="text-sm text-muted-foreground">The original action remains unchanged in session history.</p>
            <OperationResultView result={replacementResult} />
          </section>
        ) : null}
        <OperationResultView result={action.result} error={action.error} />

        {!editing ? (
          <div className="flex flex-wrap gap-2">
            {canReject ? (
              <Button
                type="button"
                variant="destructive"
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
              >{reject.isPending ? "rejecting…" : "reject proposal"}</Button>
            ) : null}
            {canConfirm ? (
              <Button
                type="button"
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
              >{confirm.isPending ? "confirming…" : action.risk === "read" ? "confirm and run" : "confirm operation"}</Button>
            ) : null}
          </div>
        ) : null}

        {action.status === "requires_ui" || action.status === "ready" ? (
          <Card size="sm" role="region" aria-label="Browser delivery">
            <CardHeader>
              <CardTitle>browser delivery</CardTitle>
              <CardDescription>
                Confirmation handed off this operation; it did not complete the
                upload, download, stream, or task. The outcome below is local to
                this browser request.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex min-w-0 flex-col gap-3">
              {descriptorQ.isLoading ? (
                <div role="status" className="flex items-center gap-2 text-muted-foreground"><Spinner aria-hidden="true" />Loading browser delivery…</div>
              ) : null}
              {descriptorQ.error ? <Alert variant="destructive"><AlertDescription>{apiErrDetail(descriptorQ.error)}</AlertDescription></Alert> : null}
              {descriptor && "wizard_id" in descriptor.binding ? (
                <Button
                  type="button"
                  className="self-start"
                  disabled={!canDeliver}
                  onClick={() => onOpenWizard(descriptor.binding && "wizard_id" in descriptor.binding ? descriptor.binding.wizard_id : "")}
                >open operation wizard</Button>
              ) : descriptor && "method" in descriptor.binding ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    disabled={!canDeliver || deliveryRunning || finishedNonRepeatableDelivery}
                    onClick={startDelivery}
                  >{finishedNonRepeatableDelivery ? "browser request finished" : deliveryRunning ? "delivery in progress…" : deliveryLabel}</Button>
                  {deliveryRunning ? (
                    <Button type="button" variant="outline" onClick={() => deliveryController.current?.abort()}>
                      cancel browser delivery
                    </Button>
                  ) : null}
                </div>
              ) : descriptor ? (
                <Alert variant="destructive">
                  <AlertDescription>This operation does not expose a supported browser delivery binding. No delivery was started.</AlertDescription>
                </Alert>
              ) : null}
              {deliveryRunning && descriptor?.delivery === "stream" ? (
                <Alert role="status" aria-live="polite"><AlertDescription>stream live · {streamEventCount} event(s) received</AlertDescription></Alert>
              ) : null}
              {streamEvents.length > 0 ? (
                <ScrollArea role="region" aria-label="Stream events" className="max-h-80">
                  <div className="grid gap-2">
                    {streamEventCount > streamEvents.length ? (
                      <p className="text-sm text-muted-foreground">Showing the latest {streamEvents.length} of {streamEventCount} received events.</p>
                    ) : null}
                    {streamEvents.map((event, index) => (
                      <article key={`${streamEventCount}-${index}`} className="min-w-0 border-l-2 border-primary bg-muted/40 p-2">
                        <header className="mb-1 text-xs text-muted-foreground">{event.event}{event.id ? ` · ${event.id}` : ""}</header>
                        <StructuredValue value={event.data} />
                      </article>
                    ))}
                  </div>
                </ScrollArea>
              ) : null}
              {browserOutcome ? <OperationResultView result={browserOutcome} /> : null}
            </CardContent>
          </Card>
        ) : null}
      </div>
    </OperationDialogShell>
  );
}
