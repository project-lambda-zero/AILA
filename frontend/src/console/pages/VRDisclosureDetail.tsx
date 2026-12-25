import { useEffect, useState } from "react";
import type { JSX } from "react";
import { TextMessagePartProvider } from "@assistant-ui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { MarkdownText } from "@/components/assistant-ui/elements/markdown-text";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

import { apiErrDetail, readStr } from "../../api/parse";
import {
  getVRDisclosure,
  regenerateVRDisclosure,
  renderVRDisclosure,
  saveVRDisclosureSections,
  VR_DISCLOSURE_SECTION_KEYS,
  vrDisclosureKeys,
  type VRDisclosureSectionKey,
  type VRDisclosureSections,
  type VRDisclosureSubmission,
  type VRRenderedSubmission,
} from "../../api/vrDisclosures";

const SECTION_LABELS: Record<VRDisclosureSectionKey, string> = {
  summary: "Summary",
  technical_details: "Technical details",
  reproduction: "Reproduction",
  patches: "Patches",
  references: "References",
};

function emptySections(): VRDisclosureSections {
  return {
    summary: "",
    technical_details: "",
    reproduction: "",
    patches: "",
    references: "",
  };
}

function editableSections(submission: VRDisclosureSubmission): VRDisclosureSections {
  const sections = emptySections();
  for (const key of VR_DISCLOSURE_SECTION_KEYS) sections[key] = submission.sections[key] ?? "";
  return sections;
}

function ValidationErrors({ errors }: { errors: string[] }): JSX.Element {
  return (
    <Alert variant="destructive" aria-label="Disclosure validation errors">
      <AlertTitle>Submission needs attention</AlertTitle>
      <AlertDescription>
        <ul className="m-0 list-disc pl-5">
          {errors.map((error) => <li key={error}>{error}</li>)}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function DisclosureDetailBody({ id }: { id: string }): JSX.Element {
  const queryClient = useQueryClient();
  const detail = useQuery({
    queryKey: vrDisclosureKeys.detail(id),
    queryFn: () => getVRDisclosure(id),
    enabled: id !== "",
    retry: false,
  });
  const submission = detail.data;
  const [draft, setDraft] = useState<VRDisclosureSections>(emptySections);
  const [dirty, setDirty] = useState(false);
  const [rendered, setRendered] = useState<VRRenderedSubmission | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);

  // A background refresh may not clobber an operator's in-progress edits.
  useEffect(() => {
    if (submission && !dirty) setDraft(editableSections(submission));
  }, [submission, dirty]);

  const refreshSubmission = (updated: VRDisclosureSubmission): void => {
    queryClient.setQueryData(vrDisclosureKeys.detail(id), updated);
    void queryClient.invalidateQueries({ queryKey: vrDisclosureKeys.list });
  };

  const save = useMutation({
    mutationFn: () => saveVRDisclosureSections(id, draft),
    onSuccess: (updated) => {
      refreshSubmission(updated);
      setDraft(editableSections(updated));
      setDirty(false);
      setRendered(null);
      setNotice("Sections saved. Render the submission to update the preview and validation.");
    },
  });

  const render = useMutation({
    mutationFn: () => renderVRDisclosure(id),
    onSuccess: (result) => {
      setRendered(result);
      setNotice(null);
      void queryClient.invalidateQueries({ queryKey: vrDisclosureKeys.detail(id) });
      void queryClient.invalidateQueries({ queryKey: vrDisclosureKeys.list });
    },
  });

  const regenerate = useMutation({
    mutationFn: () => regenerateVRDisclosure(id),
    onSuccess: (updated) => {
      refreshSubmission(updated);
      setDraft(editableSections(updated));
      setDirty(false);
      setRendered(null);
      setConfirmRegenerate(false);
      setNotice("Sections regenerated from the finding. Render the submission to update the preview and validation.");
    },
  });

  const updateSection = (key: VRDisclosureSectionKey, value: string): void => {
    setDraft((current) => ({ ...current, [key]: value }));
    setDirty(true);
    setNotice(null);
  };

  const busy = save.isPending || render.isPending || regenerate.isPending;
  const recordedErrors = rendered?.validation_errors ?? submission?.validation_errors ?? [];

  if (id === "") {
    return <Alert variant="destructive"><AlertDescription>This disclosure row has no id.</AlertDescription></Alert>;
  }
  if (detail.isPending) {
    return <div className="flex items-center gap-2 p-3 text-sm text-muted-foreground" role="status"><Spinner />Loading disclosure…</div>;
  }
  if (detail.isError || !submission) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Unable to load disclosure</AlertTitle>
        <AlertDescription>{apiErrDetail(detail.error)}</AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2" aria-label="Disclosure summary">
        <Badge variant="outline">{submission.track_info?.display_name ?? submission.track_id}</Badge>
        <Badge variant="secondary">{submission.status}</Badge>
        <Badge variant="outline">{submission.poc_tier.replaceAll("_", " ")}</Badge>
        <span className="font-mono text-xs text-muted-foreground">finding {submission.finding_id}</span>
      </div>

      <form
        aria-label="Disclosure sections"
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!dirty || busy) return;
          setNotice(null);
          save.mutate();
        }}
      >
        <FieldGroup className="gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0 text-sm font-medium">Structured sections</h3>
            {dirty ? <Badge variant="outline">Unsaved changes</Badge> : null}
          </div>
          {VR_DISCLOSURE_SECTION_KEYS.map((key) => (
            <Field key={key}>
              <FieldLabel htmlFor={`disclosure-${id}-${key}`}>{SECTION_LABELS[key]}</FieldLabel>
              <Textarea
                id={`disclosure-${id}-${key}`}
                value={draft[key]}
                onChange={(event) => updateSection(key, event.target.value)}
                className={key === "summary" ? "min-h-24 resize-y" : "min-h-32 resize-y font-mono text-[13px]"}
                disabled={regenerate.isPending}
              />
            </Field>
          ))}
        </FieldGroup>

        {save.isError ? (
          <Alert variant="destructive"><AlertTitle>Save failed</AlertTitle><AlertDescription>{apiErrDetail(save.error)}</AlertDescription></Alert>
        ) : null}
        {regenerate.isError ? (
          <Alert variant="destructive"><AlertTitle>Regeneration failed</AlertTitle><AlertDescription>{apiErrDetail(regenerate.error)}</AlertDescription></Alert>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!dirty || busy}>
            {save.isPending ? "Saving…" : "Save sections"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={dirty || busy}
            title={dirty ? "Save sections before rendering" : "Render the saved sections as Markdown"}
            onClick={() => {
              setRendered(null);
              setNotice(null);
              render.mutate();
            }}
          >
            {render.isPending ? "Rendering…" : "Render submission"}
          </Button>
          <Button type="button" variant="destructive" disabled={busy} onClick={() => setConfirmRegenerate(true)}>
            Regenerate from finding
          </Button>
        </div>
      </form>

      {notice ? <Alert role="status"><AlertDescription>{notice}</AlertDescription></Alert> : null}

      <section className="flex flex-col gap-2" aria-labelledby={`disclosure-validation-${id}`}>
        <h3 id={`disclosure-validation-${id}`} className="m-0 text-sm font-medium">Validation</h3>
        {render.isError ? (
          <Alert variant="destructive"><AlertTitle>Render failed</AlertTitle><AlertDescription>{apiErrDetail(render.error)}</AlertDescription></Alert>
        ) : recordedErrors.length > 0 ? (
          <ValidationErrors errors={recordedErrors} />
        ) : rendered ? (
          <Alert role="status"><AlertDescription>Validation passed. No submission errors.</AlertDescription></Alert>
        ) : (
          <p className="m-0 text-sm text-muted-foreground">Render the saved sections to validate the current submission.</p>
        )}
      </section>

      {rendered ? (
        <section className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3" aria-labelledby={`disclosure-preview-${id}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id={`disclosure-preview-${id}`} className="m-0 text-sm font-medium">Rendered submission</h3>
            <span className="font-mono text-xs text-muted-foreground">{rendered.body_format} · {rendered.rendered_at}</span>
          </div>
          {rendered.body_format === "markdown" ? (
            <TextMessagePartProvider text={rendered.body}>
              <MarkdownText />
            </TextMessagePartProvider>
          ) : (
            <pre className="m-0 overflow-auto whitespace-pre-wrap font-mono text-[13px]">{rendered.body}</pre>
          )}
        </section>
      ) : null}

      <AlertDialog
        open={confirmRegenerate}
        onOpenChange={(open) => { if (!regenerate.isPending) setConfirmRegenerate(open); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Regenerate disclosure sections?</AlertDialogTitle>
            <AlertDialogDescription>
              Regeneration replaces all structured sections and overwrites your edits with content from the underlying finding and PoC. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={regenerate.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={regenerate.isPending}
              onClick={() => {
                setNotice(null);
                regenerate.mutate();
              }}
            >
              {regenerate.isPending ? "Regenerating…" : "Regenerate and overwrite"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export interface VRDisclosureDetailProps {
  row: Record<string, unknown>;
}

/** In-row detail body for the existing vr:disclosures DataPage. */
export function VRDisclosureDetail({ row }: VRDisclosureDetailProps): JSX.Element {
  const id = readStr(row, "id") ?? "";
  return <DisclosureDetailBody key={id || "missing"} id={id} />;
}

export default VRDisclosureDetail;
