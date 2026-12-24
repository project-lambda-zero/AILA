import { useId, type JSX } from "react";

import { Badge } from "@/components/ui/badge";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  operationBinaryPlaceholders,
  type OperationBinaryFileMap,
} from "./operationBinary";

export default function OperationBinaryAttachments({
  argumentsValue,
  files,
  onChange,
  disabled = false,
}: {
  argumentsValue: Record<string, unknown>;
  files: OperationBinaryFileMap;
  onChange: (files: OperationBinaryFileMap) => void;
  disabled?: boolean;
}): JSX.Element | null {
  const id = useId();
  const placeholders = operationBinaryPlaceholders(argumentsValue);
  if (placeholders.length === 0) return null;
  return (
    <FieldSet disabled={disabled} className="rounded-lg border border-border bg-muted/30 p-3">
      <FieldLegend>file attachments</FieldLegend>
      <FieldDescription>
        File contents never enter the chat transcript. After a reload, reattach
        every file and prepare a fresh proposal before approval.
      </FieldDescription>
      <FieldGroup>
        {placeholders.map(({ path, metadata }, index) => {
          const inputId = `${id}-${index}`;
          const file = files[path];
          return (
            <Field key={path}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <FieldLabel htmlFor={inputId}>{metadata.name || path}</FieldLabel>
                <Badge variant={file ? "secondary" : "outline"}>{file ? "attached" : "required"}</Badge>
              </div>
              <Input
                id={inputId}
                type="file"
                required
                disabled={disabled}
                className="h-auto py-2"
                onChange={(event) => {
                  const selected = event.target.files?.[0];
                  if (selected) onChange({ ...files, [path]: selected });
                }}
              />
              <FieldDescription className="break-all">{path}</FieldDescription>
              <FieldDescription>
                {file
                  ? `attached: ${file.name} (${file.size} bytes)`
                  : `required: ${metadata.size} bytes${metadata.media_type ? ` · ${metadata.media_type}` : ""}`}
              </FieldDescription>
            </Field>
          );
        })}
      </FieldGroup>
    </FieldSet>
  );
}
