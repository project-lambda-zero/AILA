// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  useEffect,
  useRef,
  type ComponentProps,
  type PropsWithChildren,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AssistantRuntimeProvider,
  useAui,
  useExternalStoreRuntime,
  type AttachmentAdapter,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { ComposerAttachments } from "./attachment.shared";

const messages: ThreadMessageLike[] = [];

function Chat({
  adapter,
  children,
}: {
  adapter: AttachmentAdapter;
  children: ReactNode;
}) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
    convertMessage: (message) => message,
    onNew: async () => {},
    adapters: { attachments: adapter },
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {children}
    </AssistantRuntimeProvider>
  );
}

const PassThrough = ({ children }: PropsWithChildren) => children;
const Hidden = () => null;
const primitives: ComponentProps<typeof ComposerAttachments>["primitives"] = {
  Tooltip: PassThrough,
  TooltipProvider: PassThrough,
  TooltipContent: Hidden,
  Dialog: PassThrough,
  DialogContent: Hidden,
  DialogTitle: Hidden,
  Avatar: PassThrough,
  AvatarFallback: PassThrough,
  AvatarImage: ({ src, alt, className }) => (
    <img src={src} alt={alt} className={className} />
  ),
  renderDialogTrigger: (child: ReactElement) => child,
  renderTooltipTrigger: (child: ReactElement) => child,
  renderRemove: (child: ReactElement) => child,
};

let addAttachment: ((file: File) => Promise<void>) | undefined;
function CaptureComposer() {
  const aui = useAui();
  const callback = useRef(aui.composer.addAttachment);
  useEffect(() => {
    callback.current = aui.composer.addAttachment;
    addAttachment = (file) => callback.current(file);
  }, [aui]);
  return null;
}

function renderComposer(adapter: AttachmentAdapter) {
  addAttachment = undefined;
  render(
    <Chat adapter={adapter}>
      <ComposerAttachments primitives={primitives} />
      <CaptureComposer />
    </Chat>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ComposerAttachments", () => {
  it("shows adapter progress and announces only upload milestones", async () => {
    let releaseUpload!: () => void;
    // The ES2022 test lib predates Promise.withResolvers.
    const uploadGate = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    const adapter = {
      accept: "text/plain",
      async *add({ file }: { file: File }) {
        yield {
          id: "notes",
          type: "document",
          name: file.name,
          contentType: file.type,
          file,
          status: { type: "running", reason: "uploading", progress: 25 },
        } as const;
        await uploadGate;
        yield {
          id: "notes",
          type: "document",
          name: file.name,
          contentType: file.type,
          file,
          status: { type: "requires-action", reason: "composer-send" },
        } as const;
      },
      remove: vi.fn(async () => {}),
      async send(attachment: Parameters<AttachmentAdapter["send"]>[0]) {
        return {
          ...attachment,
          status: { type: "complete" },
          content: [{ type: "text", text: await attachment.file.text() }],
        } as const;
      },
    } satisfies AttachmentAdapter;
    renderComposer(adapter);

    let addition!: Promise<void>;
    await act(async () => {
      addition = addAttachment!(
        new File(["notes"], "notes.txt", { type: "text/plain" }),
      );
      await Promise.resolve();
    });

    const progress = await screen.findByRole("progressbar", {
      name: "Upload progress for notes.txt",
    });
    expect(progress.getAttribute("aria-valuenow")).toBe("25");
    expect(screen.getByText("Uploading 25%")).toBeTruthy();
    expect(
      screen
        .getByRole("group", {
          name: "Document attachment notes.txt, uploading 25%",
        })
        .getAttribute("tabindex"),
    ).toBeNull();
    expect(
      await screen.findByText("notes.txt upload started, 25%"),
    ).toBeTruthy();

    await act(async () => {
      releaseUpload();
      await addition;
    });
    expect(screen.getByText("Ready to send")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(
      await screen.findByText("notes.txt attached, ready to send"),
    ).toBeTruthy();
  });

  it("surfaces adapter errors and retries through the real adapter", async () => {
    let attempts = 0;
    const adapter = {
      accept: "text/plain",
      add: vi.fn(async function* ({ file }: { file: File }) {
        attempts += 1;
        yield {
          id: `notes-${attempts}`,
          type: "document",
          name: file.name,
          contentType: file.type,
          file,
          status: { type: "running", reason: "uploading", progress: 50 },
        } as const;
        if (attempts === 1) throw new Error("Network offline");
        yield {
          id: `notes-${attempts}`,
          type: "document",
          name: file.name,
          contentType: file.type,
          file,
          status: { type: "requires-action", reason: "composer-send" },
        } as const;
      }),
      remove: vi.fn(async () => {}),
      async send(attachment: Parameters<AttachmentAdapter["send"]>[0]) {
        return {
          ...attachment,
          status: { type: "complete" },
          content: [{ type: "text", text: await attachment.file.text() }],
        } as const;
      },
    } satisfies AttachmentAdapter;
    renderComposer(adapter);

    await act(async () => {
      const addition = addAttachment!(
        new File(["notes"], "notes.txt", { type: "text/plain" }),
      );
      await expect(addition).rejects.toThrow("Network offline");
    });
    expect(screen.getByText("Upload failed")).toBeTruthy();
    expect(screen.getByText("Network offline")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Retry upload notes.txt" }),
    );
    await waitFor(() => expect(adapter.add).toHaveBeenCalledTimes(2));
    expect(adapter.remove).toHaveBeenCalledOnce();
    expect(await screen.findByText("Ready to send")).toBeTruthy();
    expect(screen.queryByText("Network offline")).toBeNull();
  });
});
