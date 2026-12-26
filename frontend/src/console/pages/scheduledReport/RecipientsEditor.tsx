/** Email recipient chips built on the shared wizard chip control. */

import type { JSX } from "react";

import { ChipInput } from "../../wizards";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function RecipientsEditor({
  recipients,
  onChange,
  error,
}: {
  recipients: string[];
  onChange: (recipients: string[]) => void;
  error?: string;
}): JSX.Element {
  return (
    <ChipInput
      id="scheduled-report-recipients"
      label="Recipient email addresses"
      values={recipients}
      onChange={onChange}
      placeholder="ops@example.com"
      help="Press Enter or choose Add after each address. Every recipient receives the generated report when the schedule fires."
      externalError={error}
      validate={(value) => EMAIL_RE.test(value) ? null : "Enter a complete email address, such as ops@example.com."}
    />
  );
}
