import { useCallback, useRef, useState, type JSX } from "react";

import { Card, CardContent } from "@/components/ui/card";
import { useCreateSession } from "../../api/sessions";
import type { SessionOperationAction } from "../../api/operations";
import OperationActionDialog from "../chat/OperationActionDialog";
import OperationCatalog from "../chat/OperationCatalog";
import type { OperationBinaryFileMap } from "../chat/operationBinary";
import type { OperationSecretMap } from "../chat/operationSecrets";
import type { ModulePageProps } from "../contract";
import { resolveWizard } from "../wizards";
import { ConsoleWindow } from "../window";

/** Operator-owned discovery surface. Browsing is session-free; a durable session
 * is allocated only when a valid operation invocation is submitted. */
export default function OperationsPage(props: ModulePageProps): JSX.Element {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const pendingSession = useRef<Promise<string> | null>(null);
  const { mutateAsync: createSession } = useCreateSession();
  const [selectedAction, setSelectedAction] = useState<SessionOperationAction | null>(null);
  const [catalogVisible, setCatalogVisible] = useState(true);
  const [actionFiles, setActionFiles] = useState<Record<string, OperationBinaryFileMap>>({});
  const [actionSecrets, setActionSecrets] = useState<Record<string, OperationSecretMap>>({});

  const ensureSession = useCallback((): Promise<string> => {
    if (sessionIdRef.current !== null) return Promise.resolve(sessionIdRef.current);
    if (pendingSession.current !== null) return pendingSession.current;
    const request = createSession({ title: "Operations" }).then((session) => {
      sessionIdRef.current = session.session_id;
      setSessionId(session.session_id);
      return session.session_id;
    }).finally(() => {
      pendingSession.current = null;
    });
    pendingSession.current = request;
    return request;
  }, [createSession]);

  const openAction = (
    action: SessionOperationAction,
    files: OperationBinaryFileMap,
    secrets: OperationSecretMap,
  ): void => {
    setActionFiles((current) => ({ ...current, [action.id]: files }));
    setActionSecrets((current) => ({ ...current, [action.id]: secrets }));
    setSelectedAction(action);
    setCatalogVisible(false);
  };

  const openWizard = (wizardId: string): void => {
    const wizard = resolveWizard(wizardId);
    if (!wizard) return;
    if (wizard.open.kind === "intake") props.onOpenIntake?.({ moduleId: wizard.module });
    else props.onOpenPage?.(wizard.open.moduleKey, wizard.open.section, wizard.label);
  };

  return (
    <ConsoleWindow
      id={props.windowId}
      kind="page"
      title={props.title}
      isFocused={props.isFocused}
      onFocus={props.onFocus}
      onClose={props.onBack}
      onMinimize={props.onMinimize}
      isFullscreen={props.isFullscreen}
      onToggleFullscreen={props.onToggleFullscreen}
    >
      <Card size="sm" role="region" aria-label="Operations" className="m-4">
        <CardContent className="text-sm text-muted-foreground">
          Discover and run platform operations. A durable session is created only when an operation is submitted.
        </CardContent>
      </Card>
      {catalogVisible ? (
        <OperationCatalog
          sessionId={sessionId}
          ensureSession={ensureSession}
          onClose={props.onBack}
          onOpenAction={openAction}
        />
      ) : null}
      {selectedAction && sessionId ? (
        <OperationActionDialog
          key={selectedAction.id}
          sessionId={sessionId}
          initialAction={selectedAction}
          files={actionFiles[selectedAction.id]}
          onFilesChange={(actionId, files) => setActionFiles((current) => ({ ...current, [actionId]: files }))}
          secrets={actionSecrets[selectedAction.id]}
          onSecretsChange={(actionId, secrets) => setActionSecrets((current) => ({ ...current, [actionId]: secrets }))}
          onReplaceAction={openAction}
          onClose={() => {
            setSelectedAction(null);
            setCatalogVisible(true);
          }}
          onOpenWizard={openWizard}
        />
      ) : null}
    </ConsoleWindow>
  );
}
