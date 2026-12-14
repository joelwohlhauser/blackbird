import type { DesktopPreviewShortcut } from "@t3tools/contracts";

export type PreviewAction =
  | "toggle-panel"
  | "refresh"
  | "back"
  | "forward"
  | "focus-url"
  | "zoom-in"
  | "zoom-out"
  | "reset-zoom"
  | DesktopPreviewShortcut;

const EVENT_NAME = "t3code:preview-action";

interface PreviewActionEvent {
  action: PreviewAction;
  runtimeTabId?: string | undefined;
}

export function dispatchPreviewAction(
  action: PreviewAction,
  runtimeTabId?: string,
  view: Window = window,
): void {
  if (typeof window === "undefined") return;
  const focusedTabId = view.document.activeElement?.closest<HTMLElement>(
    "[data-preview-runtime-tab-id]",
  )?.dataset.previewRuntimeTabId;
  view.dispatchEvent(
    new CustomEvent<PreviewActionEvent>(EVENT_NAME, {
      detail: { action, runtimeTabId: runtimeTabId ?? focusedTabId },
    }),
  );
}

export function subscribePreviewAction(
  listener: (action: PreviewAction, runtimeTabId?: string) => void,
  view?: Window,
): () => void {
  if (typeof window === "undefined") return () => {};
  const target = view ?? window;
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<PreviewActionEvent>).detail;
    listener(detail.action, detail.runtimeTabId);
  };
  target.addEventListener(EVENT_NAME, handler);
  return () => target.removeEventListener(EVENT_NAME, handler);
}
