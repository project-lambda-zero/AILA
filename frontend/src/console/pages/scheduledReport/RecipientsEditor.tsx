/** Step 3 editors for the scheduled-report wizard: one valid email per chip. */

import { Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import type { JSX, KeyboardEvent } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function RecipientsEditor({
  recipients,
  onChange,
}: {
  recipients: string[];
  onChange: (recipients: string[]) => void;
}): JSX.Element {
  const [draft, setDraft] = useState<string>("");
  const [invalid, setInvalid] = useState<boolean>(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const add = (): void => {
    const v = draft.trim();
    if (v === "") return;
    if (!EMAIL_RE.test(v)) {
      setInvalid(true);
      inputRef.current?.focus();
      return;
    }
    onChange([...recipients, v]);
    setDraft("");
    setInvalid(false);
  };

  return (
    <FieldGroup>
      <FieldDescription>
        Each recipient receives the generated report after every scheduled run. Invalid entries stay in the input for correction.
      </FieldDescription>
      <Field data-invalid={invalid || undefined}>
        <div className="flex items-center gap-1.5">
          <Input
            ref={inputRef}
            aria-label="Recipient email"
            aria-invalid={invalid || undefined}
            className="min-w-0 flex-1"
            value={draft}
            placeholder="ops@example.com"
            onChange={(event) => {
              setDraft(event.target.value);
              if (invalid) setInvalid(false);
            }}
            onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
              if (event.key === "Enter") {
                event.preventDefault();
                add();
              }
            }}
          />
          <Button type="button" onClick={add}><Plus aria-hidden="true" />add</Button>
        </div>
        {invalid ? <FieldError errors={[{ message: "Enter a valid email address, such as name@example.com." }]} /> : null}
      </Field>
      {recipients.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {recipients.map((recipient) => (
            <Badge key={recipient} variant="secondary" className="h-auto gap-1 py-1 pl-2 font-mono">
              {recipient}
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`remove ${recipient}`}
                onClick={() => onChange(recipients.filter((value) => value !== recipient))}
              >
                <X aria-hidden="true" />
              </Button>
            </Badge>
          ))}
        </div>
      ) : null}
    </FieldGroup>
  );
}
