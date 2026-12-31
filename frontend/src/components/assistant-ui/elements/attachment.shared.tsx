"use client";

import {
  type FC,
  type PropsWithChildren,
  type ReactElement,
  type ReactNode,
  type KeyboardEventHandler,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  XIcon,
  PlusIcon,
  FileText,
  Loader2Icon,
  AlertCircleIcon,
} from "lucide-react";
import {
  AttachmentPrimitive,
  ComposerPrimitive,
  MessagePrimitive,
  useAuiState,
} from "@assistant-ui/react";
import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button";
import { SessionFileDownload } from "@/components/assistant-ui/elements/file";
import { useAttachmentState } from "./attachment-state";
import { cn } from "@/lib/utils";
import { helperText } from "./surfaces";

type Container = FC<{ children: ReactNode; className?: string }>;
type RenderTrigger = (child: ReactElement) => ReactElement;

type AttachmentPrimitives = {
  Tooltip: Container;
  TooltipProvider: Container;
  TooltipContent: FC<PropsWithChildren<{ side: "top" }>>;
  Dialog: Container;
  DialogContent: Container;
  DialogTitle: Container;
  Avatar: Container;
  AvatarFallback: Container;
  AvatarImage: FC<{ src: string | undefined; alt: string; className: string }>;
  avatarClassName?: string;
  previewKeys?: {
    onKeyDown: KeyboardEventHandler<HTMLDivElement>;
    onKeyUp: KeyboardEventHandler<HTMLDivElement>;
  };
  renderDialogTrigger: RenderTrigger;
  renderTooltipTrigger: RenderTrigger;
  renderRemove: RenderTrigger;
};

type AttachmentPreviewProps = {
  src: string;
  name: string;
};

const AttachmentPreview: FC<AttachmentPreviewProps> = ({ src, name }) => {
  const [isLoaded, setIsLoaded] = useState(false);
  return (
    // A picture wrapper marks a deliberate native img for the Next.js lint, because
    // next/image needs per-host config for runtime URLs and only exists in Next.js.
    <span className="block aspect-[4/3] max-h-[80dvh] w-full">
      <img
        src={src}
        alt={`Preview of ${name}`}
        width={1280}
        height={960}
        className={cn(
          "block h-full w-full rounded-sm object-contain transition-opacity duration-300 motion-reduce:transition-none",
          isLoaded
            ? "aui-attachment-preview-image-loaded opacity-100"
            : "aui-attachment-preview-image-loading opacity-0",
        )}
        onLoad={() => setIsLoaded(true)}
      />
    </span>
  );
};

type AttachmentProps = { primitives: AttachmentPrimitives };

const AttachmentUI: FC<AttachmentProps> = ({ primitives }) => {
  const {
    Tooltip,
    TooltipProvider,
    TooltipContent,
    Dialog,
    DialogContent,
    DialogTitle,
    Avatar,
    AvatarFallback,
    AvatarImage,
  } = primitives;
  const {
    isComposer,
    src,
    isImage,
    name,
    typeLabel,
    uploadState,
    progress,
    progressMilestone,
    statusText,
    isUploading,
    isError,
    isPaused,
    errorMessage,
    canRetry,
    isRetrying,
    retryError,
    retry,
  } = useAttachmentState();
  const sentFile = useAuiState((state) => state.attachment.content?.find((part) => (
    part.type === "file" && part.sourceType === "id" && typeof part.data === "string" && part.data.length > 0
  )));
  const [announcement, setAnnouncement] = useState("");
  const previousUploadRef = useRef<{
    state: typeof uploadState;
    milestone: typeof progressMilestone;
  }>({ state: undefined, milestone: undefined });

  useEffect(() => {
    if (!isComposer) return;
    const previous = previousUploadRef.current;
    let nextAnnouncement = "";
    if (uploadState === "uploading") {
      if (previous.state !== "uploading") {
        nextAnnouncement = `${name} upload started${
          progressMilestone ? `, ${progressMilestone}%` : ""
        }`;
      } else if (
        progressMilestone !== undefined &&
        progressMilestone > (previous.milestone ?? 0)
      ) {
        nextAnnouncement = `${name} upload ${progressMilestone}%`;
      }
    } else if (uploadState === "ready" && previous.state !== "ready") {
      nextAnnouncement = `${name} attached, ready to send`;
    } else if (uploadState === "error" && previous.state !== "error") {
      nextAnnouncement = `${name} upload failed. ${errorMessage ?? ""}`;
    } else if (uploadState === "paused" && previous.state !== "paused") {
      nextAnnouncement = `${name} upload paused. ${errorMessage ?? ""}`;
    } else if (
      uploadState === "complete" &&
      previous.state !== undefined &&
      previous.state !== "complete"
    ) {
      nextAnnouncement = `${name} upload complete`;
    }
    previousUploadRef.current = {
      state: uploadState,
      milestone: progressMilestone,
    };
    setAnnouncement(nextAnnouncement);
  }, [
    errorMessage,
    isComposer,
    name,
    progressMilestone,
    uploadState,
  ]);

  const visibleError = retryError ?? errorMessage;

  const tile = primitives.renderTooltipTrigger(
    <div
      className={cn(
        "aui-attachment-tile bg-muted hover:after:bg-foreground/10 focus-visible:ring-ring/50 relative size-14 overflow-hidden rounded-[calc(var(--composer-radius,1rem)-var(--composer-padding,8px))] transition-transform outline-none after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-black/10 after:transition-colors after:ring-inset focus-visible:ring-1 motion-reduce:transition-none dark:after:ring-white/10",
        src ? "cursor-zoom-in active:scale-[0.96]" : "cursor-default",
        isError && "after:ring-destructive/60 dark:after:ring-destructive/60",
      )}
      role={src ? "button" : "group"}
      tabIndex={src ? 0 : undefined}
      {...(src && primitives.previewKeys)}
      aria-label={`${src ? `Preview ${name}` : `${typeLabel} attachment ${name}`}${
        isError
          ? ", upload failed"
          : isPaused
            ? ", upload paused"
            : isUploading
              ? `, uploading${progress === undefined ? "" : ` ${Math.round(progress)}%`}`
              : uploadState === "ready"
                ? ", ready to send"
                : ""
      }`}
    >
      <Avatar
        className={cn(
          "aui-attachment-tile-avatar h-full w-full rounded-none",
          primitives.avatarClassName,
        )}
      >
        <AvatarImage
          src={src}
          alt=""
          className="aui-attachment-tile-image rounded-none object-cover"
        />
        <AvatarFallback>
          <FileText className="aui-attachment-tile-fallback-icon text-muted-foreground/80 size-6 stroke-[1.5]" />
        </AvatarFallback>
      </Avatar>
      {isUploading && (
        <div
          aria-hidden="true"
          className="aui-attachment-tile-uploading bg-background/60 animate-in fade-in-0 absolute inset-0 flex items-center justify-center backdrop-blur-[2px] motion-reduce:animate-none"
        >
          <Loader2Icon className="text-muted-foreground size-4 animate-spin" />
        </div>
      )}
      {(isError || isPaused) && (
        <div
          aria-hidden="true"
          className="aui-attachment-tile-error bg-background/70 animate-in fade-in-0 absolute inset-0 flex items-center justify-center backdrop-blur-[2px] motion-reduce:animate-none"
        >
          <AlertCircleIcon
            className={cn(
              "size-4",
              isError ? "text-destructive" : "text-muted-foreground",
            )}
          />
        </div>
      )}
    </div>,
  );
  return (
    <TooltipProvider>
      <Tooltip>
        <AttachmentPrimitive.Root
          className={cn(
            "aui-attachment-root relative",
            isComposer &&
              "aui-composer-attachment w-32 animate-in fade-in-0 zoom-in-95 duration-200 motion-reduce:animate-none",
            isImage &&
              !isComposer &&
              "aui-attachment-root-message only:*:first:size-24",
          )}
        >
          {src ? (
            <Dialog>
              {primitives.renderDialogTrigger(tile)}
              <DialogContent className="aui-attachment-preview-dialog-content [&>button]:bg-foreground/60 [&>button]:hover:bg-foreground/80 [&_svg]:text-background p-2 sm:max-w-3xl [&>button]:rounded-full [&>button]:p-1 [&>button]:opacity-100 [&>button]:ring-0!">
                <DialogTitle className="aui-sr-only sr-only">
                  Preview {name}
                </DialogTitle>
                <div className="aui-attachment-preview bg-background relative mx-auto flex max-h-[80dvh] w-full items-center justify-center overflow-hidden rounded-sm">
                  <AttachmentPreview src={src} name={name} />
                </div>
              </DialogContent>
            </Dialog>
          ) : (
            tile
          )}
          {!isComposer && !isImage ? (
            <div className="mt-1 flex max-w-56 items-center justify-end gap-1">
              <p className="aui-attachment-name text-muted-foreground min-w-0 truncate text-xs">
                {name}
              </p>
              {sentFile?.type === "file" && sentFile.sourceType === "id" ? (
                <SessionFileDownload attachmentId={sentFile.data} filename={sentFile.filename ?? name} />
              ) : null}
            </div>
          ) : null}
          {isComposer &&
            primitives.renderRemove(
              <TooltipIconButton
                tooltip={`Remove ${name}`}
                className="aui-attachment-tile-remove absolute end-1 top-1 size-5 rounded-full bg-black/50! text-white after:absolute after:-inset-1.5 hover:bg-black/70! hover:text-white! active:scale-[0.96] motion-reduce:transition-none"
                side="top"
                disabled={isRetrying}
              >
                <XIcon className="aui-attachment-remove-icon size-3 stroke-[2.5]" />
              </TooltipIconButton>,
            )}
          {isComposer && statusText ? (
            <div className={cn("aui-attachment-status mt-1.5 flex w-full flex-col gap-1", helperText)}>
              <p className="aui-attachment-name text-muted-foreground truncate">
                {name}
              </p>
              <p
                className={cn(
                  "aui-attachment-status-label font-medium",
                  isError && "text-destructive",
                )}
              >
                {isRetrying ? "Retrying…" : statusText}
              </p>
              {isUploading && progress !== undefined ? (
                <div
                  role="progressbar"
                  aria-label={`Upload progress for ${name}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(progress)}
                  className="bg-muted-foreground/20 h-1 w-full overflow-hidden rounded-full"
                >
                  <div
                    className="bg-primary h-full rounded-full transition-[width] motion-reduce:transition-none"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              ) : null}
              {visibleError ? (
                <p
                  className={cn(
                    "aui-attachment-error-message line-clamp-3 wrap-anywhere",
                    isError || retryError
                      ? "text-destructive"
                      : "text-muted-foreground",
                  )}
                >
                  {visibleError}
                </p>
              ) : null}
              {canRetry ? (
                <button
                  type="button"
                  className="aui-attachment-retry focus-visible:ring-ring/50 hover:text-foreground text-muted-foreground w-fit rounded-sm px-1 py-0.5 text-left font-medium outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50"
                  aria-label={`Retry upload ${name}`}
                  onClick={() => void retry()}
                  disabled={isRetrying}
                >
                  Retry
                </button>
              ) : null}
            </div>
          ) : null}
          <span
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="aui-attachment-announcement sr-only"
          >
            {announcement}
          </span>
        </AttachmentPrimitive.Root>
        <TooltipContent side="top">
          <AttachmentPrimitive.Name />
          {visibleError && (
            <p className="aui-attachment-error-message">{visibleError}</p>
          )}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};

export const UserMessageAttachments: FC<AttachmentProps> = ({ primitives }) => {
  return (
    <div className="aui-user-message-attachments-end col-span-full col-start-1 row-start-1 flex w-full flex-row justify-end gap-2 empty:hidden">
      <MessagePrimitive.Attachments>
        {() => <AttachmentUI primitives={primitives} />}
      </MessagePrimitive.Attachments>
    </div>
  );
};

export const ComposerAttachments: FC<AttachmentProps> = ({ primitives }) => {
  return (
    <div className="aui-composer-attachments flex w-full flex-row items-center gap-2 overflow-x-auto empty:hidden">
      <ComposerPrimitive.Attachments>
        {() => <AttachmentUI primitives={primitives} />}
      </ComposerPrimitive.Attachments>
    </div>
  );
};

export function addAttachmentButton() {
  return (
    <TooltipIconButton
      tooltip="Add Attachment"
      side="bottom"
      variant="ghost"
      size="icon"
      className="aui-composer-add-attachment text-muted-foreground hover:text-foreground hover:bg-muted-foreground/15 dark:border-muted-foreground/15 dark:hover:bg-muted-foreground/30 size-7 rounded-full active:scale-[0.96] motion-reduce:transition-none"
      aria-label="Add Attachment"
    >
      <PlusIcon className="aui-attachment-add-icon size-4" />
    </TooltipIconButton>
  );
}
