"use client";

import { useCallback, useRef, useState } from "react";
import { useAui, useAuiState } from "@assistant-ui/react";
import { useAttachmentSrc } from "@/hooks/use-attachment-src";

type AttachmentUploadState =
  | "ready"
  | "uploading"
  | "error"
  | "paused"
  | "complete"
  | undefined;

export function useAttachmentState() {
  const aui = useAui();
  const isComposer = aui.attachment.source !== "message";
  const src = useAttachmentSrc();

  const isImage = useAuiState((s) => s.attachment.type === "image");
  const name = useAuiState((s) => s.attachment.name);
  const file = useAuiState((s) => s.attachment.file);
  const typeLabel = useAuiState((s) => {
    const type = s.attachment.type;
    switch (type) {
      case "image":
        return "Image";
      case "document":
        return "Document";
      case "file":
        return "File";
      default:
        return type;
    }
  });

  // A submission keeps preparing its attachments while the adapter sends
  // them. Failures and pauses remain visible instead of looking like uploads.
  const uploadState = useAuiState((s): AttachmentUploadState => {
    const status = s.attachment.status;
    if (status.type === "incomplete")
      return status.reason === "error" ? "error" : "paused";
    if (status.type === "complete") return "complete";
    if (
      status.type === "running" ||
      s.optional.message?.submission !== undefined
    )
      return "uploading";
    return "ready";
  });
  const progress = useAuiState((s) =>
    s.attachment.status.type === "running"
      ? Math.min(100, Math.max(0, s.attachment.status.progress))
      : undefined,
  );
  const progressMilestone =
    progress === undefined ? undefined : Math.floor(progress / 25) * 25;

  const statusText =
    uploadState === "uploading"
      ? `Uploading${progress === undefined ? "" : ` ${Math.round(progress)}%`}`
      : uploadState === "ready"
        ? "Ready to send"
        : uploadState === "error"
          ? "Upload failed"
          : uploadState === "paused"
            ? "Upload paused"
            : undefined;

  const errorMessage = useAuiState((s) =>
    s.attachment.status.type === "incomplete"
      ? (s.attachment.status.message ??
        (s.attachment.status.reason === "error"
          ? "Upload failed"
          : "Upload paused"))
      : undefined,
  );

  const [isRetrying, setIsRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string>();
  const retryingRef = useRef(false);
  const retry = useCallback(async () => {
    if (!file || retryingRef.current) return;
    retryingRef.current = true;
    setIsRetrying(true);
    setRetryError(undefined);
    try {
      // There is no attachment retry primitive in 0.15.40. Re-run the real
      // adapter through the composer after cleaning up the failed attachment.
      await aui.attachment.remove();
      await aui.composer.addAttachment(file);
    } catch (error) {
      setRetryError(error instanceof Error ? error.message : String(error));
    } finally {
      retryingRef.current = false;
      setIsRetrying(false);
    }
  }, [aui, file]);

  return {
    isComposer,
    src,
    isImage,
    name,
    typeLabel,
    uploadState,
    progress,
    progressMilestone,
    statusText,
    isUploading: uploadState === "uploading",
    isError: uploadState === "error",
    isPaused: uploadState === "paused",
    errorMessage,
    canRetry:
      isComposer &&
      file !== undefined &&
      (uploadState === "error" || uploadState === "paused"),
    isRetrying,
    retryError,
    retry,
  };
}
