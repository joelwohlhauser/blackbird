import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  MessageId,
  type AssistantCitation,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  createAssistantTextSelector,
  withAssistantCitationComment,
} from "@t3tools/shared/assistantCitations";
import {
  htmlRenderClearSelectionMessage,
  htmlRenderHighlightSelectionMessage,
  isHtmlRenderSelectionDismiss,
  readHtmlRenderTextSelection,
} from "@t3tools/shared/htmlRender";
import { useGT } from "gt-react";
import { MessagesSquareIcon, QuoteIcon, Volume2Icon } from "lucide-react";
import { use, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  captureAssistantTextSelection,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import {
  isSelectionRectVisible,
  observeSelectionActions,
  resolveSelectionToolbarMaxWidth,
  resolveSelectionToolbarPosition,
} from "~/lib/selectionActions";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { Button } from "../ui/button";
import { Popover, PopoverPopup } from "../ui/popover";
import { usePortalContainer } from "../ui/portal-container";
import { AssistantCitationCommentEditor } from "./AssistantCitationCommentEditor";
import { resolveAssistantCitationCommentDismissal } from "./assistantCitationCommentDismissal";
import { observeAssistantCitationCommentSource } from "./AssistantCitationSource";
import { BackgroundThreadContext } from "./backgroundThread";

type SelectionAnchor =
  | {
      kind: "text";
      sourceAnchor: AssistantCitationSourceAnchor;
      placement: Pick<
        Parameters<typeof resolveSelectionToolbarPosition>[0],
        "bounds" | "selection" | "anchorLeft"
      >;
    }
  | {
      kind: "frame";
      frame: HTMLIFrameElement;
      rect: { x: number; y: number; width: number; height: number };
    };

export function AssistantSelectionToolbar({
  viewport,
  threadRef,
  onCite,
  onAskInSideChat,
  readFromHere,
}: {
  viewport: HTMLElement | null;
  threadRef: ScopedThreadRef;
  onCite?: (citation: AssistantCitation, options?: { readonly send?: boolean }) => boolean;
  /** Starts a side chat whose unsent draft cites the selection; false keeps the selection. */
  onAskInSideChat?: (citation: AssistantCitation) => boolean;
  /** Reads a reply aloud from the start of the selection. */
  readFromHere?: {
    readonly canRead: (messageId: MessageId) => boolean;
    readonly read: (messageId: MessageId, node: Node, offset: number) => void;
  };
}) {
  const [selection, setSelection] = useState<{
    citation: AssistantCitation;
    anchor: SelectionAnchor;
    commenting: boolean;
  } | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const commentPopupRef = useRef<HTMLDivElement>(null);
  const commentInputRef = useRef<HTMLTextAreaElement>(null);
  const draftCommentRef = useRef<string | null>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);
  const backgroundThread = use(BackgroundThreadContext);
  const gt = useGT();
  const view = useOwnerWindow();
  const portalContainer = usePortalContainer();

  const closeComment = () => {
    draftCommentRef.current = null;
    setSelection(null);
  };
  const citeWithComment = (comment: string, send = false) => {
    if (
      !selection ||
      !onCite?.(withAssistantCitationComment(selection.citation, comment), { send })
    ) {
      return false;
    }
    closeComment();
    return true;
  };
  const settleComment = (reason: string) => {
    const dismissal = resolveAssistantCitationCommentDismissal({
      reason,
      draft: draftCommentRef.current,
      savedComment: undefined,
    });
    if (dismissal.kind === "keep-open") return false;
    if (dismissal.kind === "commit") return citeWithComment(dismissal.comment);
    closeComment();
    return true;
  };
  const onSourceUnavailable = useEffectEvent(() => {
    settleComment("none");
  });
  const onFrameDismiss = useEffectEvent(() => {
    if (selection?.commenting) settleComment("outside-press");
  });
  const canOpenCommentImmediately = useEffectEvent((messageId: MessageId) => {
    return Boolean(onCite) && !onAskInSideChat && readFromHere?.canRead(messageId) !== true;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches the cited DOM text for removal while the comment is open
  useEffect(() => {
    if (!selection?.commenting) return;
    const { anchor } = selection;
    if (anchor.kind === "text") {
      return observeAssistantCitationCommentSource({
        anchor: anchor.sourceAnchor,
        citation: selection.citation,
        onUnavailable: onSourceUnavailable,
      });
    }
    anchor.frame.contentWindow?.postMessage(htmlRenderHighlightSelectionMessage(), "*");
    const clearFrameHighlight = () => {
      if (view.document.activeElement !== anchor.frame) {
        anchor.frame.contentWindow?.postMessage(htmlRenderClearSelectionMessage(), "*");
      }
    };
    if (!viewport) return clearFrameHighlight;
    const observer = new MutationObserver(() => {
      if (!anchor.frame.isConnected) onSourceUnavailable();
    });
    observer.observe(viewport, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      clearFrameHighlight();
    };
  }, [selection, view, viewport]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the toolbar DOM node and places it beside the selection before paint; its size follows the actions shown
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !selection || selection.commenting || selection.anchor.kind !== "text") return;
    const viewport = { width: view.innerWidth, height: view.innerHeight };
    // Set before measuring: a narrow timeline wraps the actions, which changes the height, and
    // an earlier position near the right edge would wrap them sooner.
    toolbar.style.left = "0px";
    toolbar.style.maxWidth = `${resolveSelectionToolbarMaxWidth({ bounds: selection.anchor.placement.bounds, viewport })}px`;
    const position = resolveSelectionToolbarPosition({
      ...selection.anchor.placement,
      size: { width: toolbar.offsetWidth, height: toolbar.offsetHeight },
      viewport,
    });
    toolbar.style.left = `${position.x}px`;
    toolbar.style.top = `${position.y}px`;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document selectionchange and keydown to track text selections in the viewport
  useEffect(() => {
    if (!viewport) return;
    let pointerSelection = false;
    const onViewportPointerDown = (event: PointerEvent) => {
      if (event.isPrimary && event.button === 0) pointerSelection = true;
    };
    const onDocumentKeyDown = () => {
      pointerSelection = false;
    };
    const clear = () => setSelection((current) => (current?.commenting ? current : null));
    const update = () => {
      if (draftCommentRef.current?.trim()) return;
      const nativeSelection = view.getSelection();
      const captured = captureAssistantTextSelection(viewport, nativeSelection);
      const messageId = captured?.source.dataset.assistantCitationSource;
      if (!captured || !messageId) {
        clear();
        return;
      }
      const rect = captured.range.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      if (!isSelectionRectVisible(rect, [viewportRect])) {
        clear();
        return;
      }
      // A selection can cross blocks with different clipping ancestors.
      const common = captured.range.commonAncestorContainer;
      const walker = view.document.createTreeWalker(common, NodeFilter.SHOW_TEXT);
      let node = common.nodeType === Node.TEXT_NODE ? common : walker.nextNode();
      let visible = false;
      for (; node && !visible; node = walker.nextNode()) {
        if (!captured.range.intersectsNode(node)) continue;
        if (node.parentElement && getComputedStyle(node.parentElement).userSelect === "none")
          continue;
        const fragment = view.document.createRange();
        fragment.selectNodeContents(node);
        if (node === captured.range.startContainer) {
          fragment.setStart(node, captured.range.startOffset);
        }
        if (node === captured.range.endContainer) {
          fragment.setEnd(node, captured.range.endOffset);
        }
        if (!fragment.toString().trim()) continue;
        const lines = Array.from(fragment.getClientRects());
        if (!lines.some((line) => isSelectionRectVisible(line, [viewportRect]))) continue;
        const clips: Pick<DOMRect, "left" | "right" | "top" | "bottom">[] = [viewportRect];
        for (
          let element = node.parentElement;
          element && element !== viewport;
          element = element.parentElement
        ) {
          const style = getComputedStyle(element);
          const clipX = style.overflowX !== "visible";
          const clipY = style.overflowY !== "visible";
          if (!clipX && !clipY) continue;
          const bounds = element.getBoundingClientRect();
          const left = bounds.left + element.clientLeft;
          const top = bounds.top + element.clientTop;
          clips.push({
            left: clipX ? left : -Infinity,
            right: clipX ? left + element.clientWidth : Infinity,
            top: clipY ? top : -Infinity,
            bottom: clipY ? top + element.clientHeight : Infinity,
          });
        }
        visible = lines.some((line) => isSelectionRectVisible(line, clips));
      }
      if (!visible) {
        clear();
        return;
      }
      const sourceAnchor = { source: captured.source, range: captured.range, viewport };
      const citation: AssistantCitation = {
        version: 1,
        ...threadRef,
        messageId: MessageId.make(messageId),
        ...captured.selector,
      };
      const commentRightAway =
        pointerSelection &&
        citation.text.length <= ASSISTANT_CITATION_MAX_TEXT_LENGTH &&
        canOpenCommentImmediately(citation.messageId);
      if (commentRightAway) {
        actions.cancel();
        view.getSelection()?.removeAllRanges();
      }
      draftCommentRef.current = null;
      setSelection({
        citation,
        commenting: commentRightAway,
        anchor: {
          kind: "text",
          sourceAnchor,
          placement: {
            bounds: viewportRect,
            selection: rect,
            // The message's own edge, so every selection in it shows the actions in one column.
            anchorLeft: captured.source.getBoundingClientRect().left,
          },
        },
      });
    };
    const commentOnFrameSelection = (event: MessageEvent) => {
      if (isHtmlRenderSelectionDismiss(event.data)) {
        const fromViewportFrame = [...viewport.querySelectorAll("iframe")].some(
          (candidate) => candidate.contentWindow === event.source,
        );
        if (fromViewportFrame) onFrameDismiss();
        return;
      }
      const selected = readHtmlRenderTextSelection(event.data);
      if (!selected || draftCommentRef.current?.trim()) return;
      const frame = [...viewport.querySelectorAll("iframe")].find(
        (candidate) => candidate.contentWindow === event.source,
      );
      const messageId = frame?.closest<HTMLElement>("[data-assistant-citation-source]")?.dataset
        .assistantCitationSource;
      if (
        !frame ||
        !messageId ||
        view.document.activeElement !== frame ||
        navigator.userActivation?.isActive === false
      ) {
        return;
      }
      const text = selected.text.trim();
      const leading = selected.text.indexOf(text);
      const selector = createAssistantTextSelector(
        `${selected.before}${selected.text}${selected.after}`,
        selected.before.length + leading,
        selected.before.length + leading + text.length,
      );
      if (!selector || selector.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) return;
      draftCommentRef.current = null;
      setSelection({
        citation: {
          version: 1,
          ...threadRef,
          messageId: MessageId.make(messageId),
          ...selector,
        },
        commenting: true,
        anchor: { kind: "frame", frame, rect: selected.rect },
      });
    };
    const actions = observeSelectionActions({
      element: viewport,
      getActionElement: () => commentPopupRef.current ?? toolbarRef.current,
      restoreAfterScroll: true,
      immediateMultiClick: true,
      onSelection: update,
      onDismiss: clear,
    });
    actionsRef.current = actions;
    const focusActions = (event: KeyboardEvent) => {
      const toolbar = toolbarRef.current;
      if (
        event.key !== "Tab" ||
        event.shiftKey ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing ||
        event.defaultPrevented ||
        !toolbar ||
        toolbar.contains(event.target as Node)
      ) {
        return;
      }
      const action = toolbar.querySelector<HTMLButtonElement>("button:enabled");
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      action.focus({ preventScroll: true });
    };
    // Tab belongs to the foreground chat; a background timeline only follows its selection.
    if (!backgroundThread) view.document.addEventListener("keydown", focusActions, true);
    viewport.addEventListener("pointerdown", onViewportPointerDown);
    view.document.addEventListener("keydown", onDocumentKeyDown, true);
    view.document.addEventListener("selectionchange", actions.selectionChanged);
    view.addEventListener("message", commentOnFrameSelection);
    return () => {
      view.document.removeEventListener("keydown", focusActions, true);
      viewport.removeEventListener("pointerdown", onViewportPointerDown);
      view.document.removeEventListener("keydown", onDocumentKeyDown, true);
      view.document.removeEventListener("selectionchange", actions.selectionChanged);
      view.removeEventListener("message", commentOnFrameSelection);
      actions.dispose();
      actionsRef.current = null;
    };
  }, [backgroundThread, threadRef, view, viewport]);

  if (!selection) return null;
  if (selection.commenting || selection.anchor.kind === "frame") {
    const { anchor } = selection;
    const { messageId, start, end } = selection.citation;
    return (
      <Popover
        key={`${messageId}:${start}:${end}`}
        open
        onOpenChange={(open, eventDetails) => {
          if (!open && !settleComment(eventDetails.reason)) eventDetails.cancel();
        }}
      >
        <PopoverPopup
          side="bottom"
          align="end"
          anchor={{
            contextElement: anchor.kind === "text" ? anchor.sourceAnchor.source : anchor.frame,
            getBoundingClientRect: () => {
              if (anchor.kind === "frame") {
                const frame = anchor.frame.getBoundingClientRect();
                const { x, y, width, height } = anchor.rect;
                const left = Math.min(Math.max(frame.left + x, frame.left), frame.right);
                const right = Math.max(Math.min(frame.left + x + width, frame.right), left);
                return new DOMRect(left, frame.top + y, right - left, height);
              }
              const { range, source } = anchor.sourceAnchor;
              const rects = range.getClientRects();
              const rect = rects.item(rects.length - 1) ?? range.getBoundingClientRect();
              // Code blocks and tables scroll sideways inside the message, so the cited
              // text can end in their hidden overflow. Base UI only shifts the popup while
              // it still touches the anchor, so clamp the anchor to the message's width.
              const bounds = source.getBoundingClientRect();
              const left = Math.min(Math.max(rect.left, bounds.left), bounds.right);
              const right = Math.max(Math.min(rect.right, bounds.right), left);
              return new DOMRect(left, rect.top, right - left, rect.height);
            },
          }}
          initialFocus={() => {
            commentInputRef.current?.focus({ preventScroll: true });
            return false;
          }}
          finalFocus={false}
          ref={commentPopupRef}
          aria-label={gt`Comment on citation`}
          width="md"
          padding="compact"
        >
          <AssistantCitationCommentEditor
            citation={selection.citation}
            inputRef={commentInputRef}
            onDraftChange={(comment) => {
              draftCommentRef.current = comment;
            }}
            onSubmit={(comment) => citeWithComment(comment)}
            onSubmitAndSend={(comment) => citeWithComment(comment, true)}
            onCancel={closeComment}
          />
        </PopoverPopup>
      </Popover>
    );
  }
  const tooLong = selection.citation.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  const dismiss = () => {
    actionsRef.current?.cancel();
    setSelection(null);
  };
  const cite = () => {
    if (tooLong || !onCite) return;
    actionsRef.current?.cancel();
    view.getSelection()?.removeAllRanges();
    draftCommentRef.current = null;
    setSelection({ ...selection, commenting: true });
  };
  const askInSideChat = () => {
    if (tooLong || !onAskInSideChat?.(selection.citation)) return;
    view.getSelection()?.removeAllRanges();
    dismiss();
  };
  const { messageId } = selection.citation;
  const readable = selection.anchor.kind === "text" && readFromHere?.canRead(messageId) === true;
  const read = () => {
    if (selection.anchor.kind !== "text") return;
    const { range } = selection.anchor.sourceAnchor;
    readFromHere?.read(messageId, range.startContainer, range.startOffset);
    view.getSelection()?.removeAllRanges();
    dismiss();
  };
  if (!onCite && !onAskInSideChat && !readable) return null;
  return createPortal(
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={gt`Selection actions`}
      className="fixed z-50 flex flex-wrap gap-0.5 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
      onPointerDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          dismiss();
        }
      }}
    >
      {onCite ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={tooLong}
          aria-label={tooLong ? gt`Selection is too long to cite` : gt`Cite selection in composer`}
          onClick={cite}
        >
          <QuoteIcon aria-hidden="true" />
          {tooLong
            ? gt`Shorten selection`
            : gt({ context: "verb, button that quotes the selected text" })`Cite`}
        </Button>
      ) : null}
      {onAskInSideChat ? (
        <Button type="button" size="sm" variant="ghost" disabled={tooLong} onClick={askInSideChat}>
          <MessagesSquareIcon aria-hidden="true" />
          {gt`Ask in side chat`}
        </Button>
      ) : null}
      {readable ? (
        <Button type="button" size="sm" variant="ghost" onClick={read}>
          <Volume2Icon aria-hidden="true" />
          {gt`Read from here`}
        </Button>
      ) : null}
    </div>,
    portalContainer ?? document.body,
  );
}
