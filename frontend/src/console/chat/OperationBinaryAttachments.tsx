import { useId, type JSX } from "react";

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
    <fieldset className="operation-attachments" disabled={disabled}>
      <legend>file attachments</legend>
      <p>
        File contents never enter the chat transcript. After a reload, reattach
        every file and prepare a fresh proposal before approval.
      </p>
      {placeholders.map(({ path, metadata }, index) => {
        const inputId = `${id}-${index}`;
        const file = files[path];
        return (
          <div className="operation-field" key={path}>
            <label htmlFor={inputId}>{metadata.name || path}</label>
            <input
              id={inputId}
              type="file"
              required
              disabled={disabled}
              onChange={(event) => {
                const selected = event.target.files?.[0];
                if (selected) onChange({ ...files, [path]: selected });
              }}
            />
            <small>{path}</small>
            <small>
              {file
                ? `attached: ${file.name} (${file.size} bytes)`
                : `required: ${metadata.size} bytes${metadata.media_type ? ` · ${metadata.media_type}` : ""}`}
            </small>
          </div>
        );
      })}
    </fieldset>
  );
}
