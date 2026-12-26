/** WizardShell -- the one guided-flow chrome every chat-reachable wizard
 * renders inside. It owns:
 *   - a persistent `step N of M \u00b7 <title>` strip with a one-sentence
 *     purpose and a stock progress bar for the active step,
 *   - the Back / Next / Finish controls (Next becomes Finish on the last step;
 *     Back is disabled on the first),
 *   - a compact inline summary that lists every invalid field by label +
 *     reason whenever the primary control is disabled (no silent disables),
 *   - an inline backend-error row with a Retry control that keeps the operator
 *     on the current step rather than throwing them back to step one.
 *
 * Consumers own the per-step body (`children`), declare `steps`, drive
 * `current`, and compute the current step's `issues`. Shared chrome uses the
 * stock card, progress, button, alert, and popover primitives.
 *
 * `FieldHelp` is the shared help affordance every field label pairs with to
 * open a plain-language explanation. */

import type { JSX } from "react";
import { CircleHelp } from "lucide-react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Popover, PopoverContent, PopoverDescription, PopoverTrigger } from "@/components/ui/popover";
import { Progress } from "@/components/ui/progress";
import type { WizardShellProps, WizardSummaryItem } from "./types";

export type { WizardShellProps, WizardStepDef, WizardFieldIssue, WizardSummaryItem } from "./types";

export function WizardSummaryList({
  items,
  title = "Your choices",
}: {
  items: WizardSummaryItem[];
  title?: string;
}): JSX.Element {
  return (
    <section aria-label={title} className="min-w-0">
      <h3 className="m-0 mb-2 font-mono text-xs font-normal uppercase tracking-[0.12em] text-muted-foreground">{title}</h3>
      <dl className="m-0 flex flex-col gap-2">
        {items.map((item, index) => (
          <div key={`${item.label}-${index}`} className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3 text-[13px]">
            <dt className="text-muted-foreground">{item.label}</dt>
            <dd className="m-0 min-w-0 break-words text-foreground">
              {item.value === "" || item.value === null || item.value === undefined ? "—" : item.value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Shared field help: keyboard-operable popover with Escape, outside-click,
 * and focus behavior supplied by the stock primitive. */
export function FieldHelp({ text }: { text: string }): JSX.Element {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="min-h-8 min-w-8 rounded-full font-mono text-[13px] text-muted-foreground"
            aria-label="field help"
            title={text}
          >
            <CircleHelp aria-hidden="true" />
          </Button>
        }
      />
      <PopoverContent align="start" className="w-72 font-mono text-[13px] leading-relaxed" aria-label="field help">
        <PopoverDescription className="text-popover-foreground">{text}</PopoverDescription>
      </PopoverContent>
    </Popover>
  );
}

export function WizardShell(props: WizardShellProps): JSX.Element {
  const { steps, current, issues, heading, error, onRetry } = props;
  const total = Math.max(1, steps.length);
  const idx = Math.max(0, Math.min(current, total - 1));
  const step = steps[idx] ?? { id: "step", title: "", purpose: "" };
  const isLast = idx >= total - 1;
  const showPrimary = props.showPrimary !== false;
  const busy = props.busy === true;
  const canPrimary = issues.length === 0 && !busy;
  const canBack = idx > 0 && !busy;

  const primaryLabel = busy
    ? "working\u2026"
    : isLast
      ? props.finishLabel ?? "finish"
      : props.nextLabel ?? "next";

  return (
    <Card className="h-full min-h-0 gap-0 rounded-none border-0 bg-background py-0 font-mono text-foreground ring-0">
      <CardHeader className="shrink-0 gap-2 border-b px-4 py-3">
        {heading ? <div className="text-xs uppercase tracking-[0.16em] text-foreground">{heading}</div> : null}
        <CardTitle className="text-[13px] font-normal uppercase tracking-[0.12em] text-muted-foreground">
          {`step ${idx + 1} of ${total}`}
          {step.title ? ` · ${step.title}` : ""}
        </CardTitle>
        {step.purpose ? <CardDescription className="text-[13px]">{step.purpose}</CardDescription> : null}
        <Progress
          className="w-full gap-0"
          value={idx + 1}
          min={1}
          max={total}
          aria-label="wizard progress"
          aria-valuetext={`Step ${idx + 1} of ${total}${step.title ? `: ${step.title}` : ""}`}
        />
      </CardHeader>

      <CardContent className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 py-4">
        {props.children}
        {props.summary && props.summary.length > 0 ? (
          <aside className="mt-2 border-t border-border pt-3">
            <WizardSummaryList items={props.summary} title="Earlier choices" />
          </aside>
        ) : null}
      </CardContent>

      {!canPrimary && issues.length > 0 ? (
        <div className="shrink-0 px-4 pb-2">
          <Alert>
            <AlertTitle>{issues.length === 1 ? "1 field needs attention" : `${issues.length} fields need attention`}</AlertTitle>
            <AlertDescription className="flex flex-col gap-0.5">
              {issues.map((field, index) => (
                <span key={`${field.label}-${index}`}>
                  <span className="font-medium text-foreground">{field.label}</span>
                  {` — ${field.reason}`}
                </span>
              ))}
            </AlertDescription>
          </Alert>
        </div>
      ) : null}

      {error ? (
        <div className="shrink-0 px-4 pb-2">
          <Alert variant="destructive">
            <AlertDescription className="whitespace-pre-wrap break-words">{error}</AlertDescription>
            {onRetry ? (
              <AlertAction>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-8 font-mono text-[13px] uppercase"
                  disabled={busy}
                  onClick={onRetry}
                >
                  retry
                </Button>
              </AlertAction>
            ) : null}
          </Alert>
        </div>
      ) : null}

      <CardFooter className="shrink-0 justify-end bg-muted/50 p-3">
        <ButtonGroup aria-label="wizard actions">
          {props.onCancel ? (
            <Button
              type="button"
              variant="ghost"
              className="min-h-8 px-3 font-mono text-[13px] uppercase"
              disabled={busy}
              onClick={props.onCancel}
            >
              {props.cancelLabel ?? "cancel"}
            </Button>
          ) : null}
          {idx > 0 ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-8 px-3 font-mono text-[13px] uppercase"
              disabled={!canBack}
              onClick={props.onBack}
            >
              {props.backLabel ?? "back"}
            </Button>
          ) : null}
          {showPrimary ? (
            <Button
              type="button"
              className="min-h-8 px-4 font-mono text-[13px] uppercase"
              disabled={!canPrimary}
              aria-disabled={!canPrimary}
              onClick={isLast ? props.onFinish : props.onNext}
            >
              {primaryLabel}
            </Button>
          ) : null}
        </ButtonGroup>
      </CardFooter>
    </Card>
  );
}

export default WizardShell;
