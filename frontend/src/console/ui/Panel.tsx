import { useId } from "react";
import type { JSX, ReactNode } from "react";

export interface PanelProps {
  title: string;
  eyebrow?: ReactNode;
  actions?: ReactNode;
  status?: ReactNode;
  children?: ReactNode;
  className?: string;
  padding?: "default" | "none";
}

/** A quiet named region: spacing and type establish hierarchy without stacking
 * bordered cards inside one another. */
export function Panel({
  title,
  eyebrow,
  actions,
  status,
  children,
  className,
  padding = "default",
}: PanelProps): JSX.Element {
  const titleId = useId();
  const classes = ["ui-panel", className ?? ""].filter(Boolean).join(" ");
  return (
    <section className={classes} aria-labelledby={titleId}>
      <header className="ui-panel__header">
        <div className="ui-panel__heading">
          {eyebrow ? <div className="ui-panel__eyebrow">{eyebrow}</div> : null}
          <h2 className="ui-panel__title" id={titleId}>{title}</h2>
          {status ? <div className="ui-panel__status">{status}</div> : null}
        </div>
        {actions ? <div className="ui-panel__actions">{actions}</div> : null}
      </header>
      {children !== null && children !== undefined ? (
        <div className="ui-panel__body" data-padding={padding}>{children}</div>
      ) : null}
    </section>
  );
}

export default Panel;
