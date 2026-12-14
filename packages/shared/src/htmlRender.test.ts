import { describe, expect, it } from "vite-plus/test";

import {
  FILE_PREVIEW_BRIDGE_MARKUP,
  filePreviewFileChangedMessage,
  filePreviewFileError,
  filePreviewFileResult,
  htmlRenderClearSelectionMessage,
  htmlRenderFrameHeight,
  htmlRenderHighlightSelectionMessage,
  injectFilePreviewBridge,
  injectHtmlRenderBootstrap,
  isHtmlRenderSelectionDismiss,
  readFilePreviewFileRequest,
  readFilePreviewUnwatch,
  readHtmlRenderMessage,
  readHtmlRenderImageRequest,
  readHtmlRenderLinkRequest,
  readHtmlRenderTextSelection,
} from "./htmlRender.ts";
import { htmlRenderFromToolItem } from "./toolOutput.ts";

const reference = { attachmentId: "thread-abc-123.html", title: "Chart", height: 420 };

describe("htmlRenderFrameHeight", () => {
  const responsive = {
    attachmentId: "a",
    title: "Report",
    height: 600,
    heights: [
      [728, 350],
      [1000, 700],
      [1144, 250],
    ],
  } as const;

  it("uses the last measured height at and above the widest sampled width", () => {
    expect(
      [1143, 1144, 1145, 1300].map((width) => htmlRenderFrameHeight(responsive, width)),
    ).toEqual([700, 250, 250, 250]);
  });
});

describe("injectHtmlRenderBootstrap", () => {
  it("puts the theme ahead of the page's own head content", () => {
    const html =
      "<!doctype html><html><head><style>:root{--background:red}</style></head><body>x</body></html>";
    const injected = injectHtmlRenderBootstrap(html);
    const themeAt = injected.indexOf('<style id="t3-theme">');
    expect(themeAt).toBeGreaterThan(injected.indexOf("<head>"));
    expect(themeAt).toBeLessThan(injected.indexOf(":root{--background:red}"));
    expect(injected).toContain('<meta charset="utf-8">');
    expect(injected).toContain('name="viewport"');
  });

  it("wraps fragments without a head and keeps existing meta tags", () => {
    const fragment =
      '<meta charset="utf-8"><meta data-if="a<b" name="viewport" content="width=device-width"><p>hi</p>';
    const injected = injectHtmlRenderBootstrap(fragment);
    expect(injected.startsWith("<!doctype html><head>")).toBe(true);
    expect(injected.match(/charset/g)).toHaveLength(1);
    expect(injected.match(/name="viewport"/g)).toHaveLength(1);
    expect(injected.endsWith("<p>hi</p>")).toBe(true);
  });

  it.each(["<!-->", "<!--->", "<!-- x --!>"])(
    "finds the head and viewport after the comment %s",
    (comment) => {
      const html = `${comment}<html><head><meta name="viewport" content="width=1"></head><body><!-- --></body></html>`;
      const injected = injectHtmlRenderBootstrap(html);
      expect(injected.indexOf('<meta charset="utf-8">')).toBe(
        html.indexOf("<head>") + "<head>".length,
      );
      expect(injected.match(/name="viewport"/g)).toHaveLength(1);
    },
  );
});

describe("readHtmlRenderLinkRequest", () => {
  it("accepts only http(s) URLs in an MCP Apps ui/open-link request", () => {
    const link = (url: unknown, modifiers = {}) => ({
      jsonrpc: "2.0",
      id: 1,
      method: "ui/open-link",
      params: { url, ...modifiers },
    });
    expect(readHtmlRenderLinkRequest(link("https://example.com/a"))).toEqual({
      id: 1,
      url: "https://example.com/a",
      metaKey: false,
      ctrlKey: false,
    });
    expect(
      readHtmlRenderLinkRequest(link("https://example.com/a", { metaKey: true, ctrlKey: "yes" })),
    ).toEqual({ id: 1, url: "https://example.com/a", metaKey: true, ctrlKey: false });
    expect(readHtmlRenderLinkRequest(link("javascript:alert(1)"))).toBeUndefined();
    expect(readHtmlRenderLinkRequest(link("file:///etc/passwd"))).toBeUndefined();
    expect(
      readHtmlRenderLinkRequest({
        jsonrpc: "2.0",
        method: "ui/open-link",
        params: { url: "https://example.com" },
      }),
    ).toBeUndefined();
    expect(
      readHtmlRenderLinkRequest({ type: "t3-html-render-link", url: "https://example.com" }),
    ).toBeUndefined();
  });
});

describe("readHtmlRenderImageRequest", () => {
  it("accepts http(s) and inline image URLs in an open-image notification", () => {
    const image = (params: unknown) => ({
      jsonrpc: "2.0",
      method: "t3/notifications/open-image",
      params,
    });
    expect(
      readHtmlRenderImageRequest(image({ src: "data:image/png;base64,AA", name: " Chart " })),
    ).toEqual({ images: [{ src: "data:image/png;base64,AA", name: "Chart" }], index: 0 });
    expect(readHtmlRenderImageRequest(image({ src: "https://example.com/a.png" }))).toEqual({
      images: [{ src: "https://example.com/a.png", name: "Image" }],
      index: 0,
    });
    const boundaryImage = readHtmlRenderImageRequest(
      image({ src: "https://example.com/a.png", name: "a".repeat(199) + "😀" }),
    );
    expect(boundaryImage?.images[0]?.name.isWellFormed()).toBe(true);
    expect(boundaryImage?.images[0]?.name).toBe("a".repeat(199));
    const modifiedEmoji = readHtmlRenderImageRequest(
      image({ src: "https://example.com/a.png", name: "a".repeat(197) + "👍🏽" }),
    );
    expect(modifiedEmoji?.images[0]?.name).toBe("a".repeat(197));
    expect(readHtmlRenderImageRequest(image({ src: "javascript:alert(1)" }))).toBeUndefined();
    expect(readHtmlRenderImageRequest(image({ src: "data:text/html,<p>" }))).toBeUndefined();
    expect(readHtmlRenderImageRequest(image({ src: "blob:null/1" }))).toBeUndefined();
  });

  it("opens an image the page rendered from an octet-stream data URL", () => {
    const src = "data:application/octet-stream;base64,/9j/4AAQSkZJRg==";
    expect(
      readHtmlRenderImageRequest({
        jsonrpc: "2.0",
        method: "t3/notifications/open-image",
        params: { src, name: "Photo", images: [{ src, name: "Photo" }], index: 0 },
      }),
    ).toEqual({ images: [{ src, name: "Photo" }], index: 0 });
    for (const generic of ["data:binary/octet-stream;base64,AA", "data:;base64,AA"]) {
      expect(
        readHtmlRenderImageRequest({
          jsonrpc: "2.0",
          method: "t3/notifications/open-image",
          params: { src: generic },
        }),
      ).toEqual({ images: [{ src: generic, name: "Image" }], index: 0 });
    }
  });
});

describe("readHtmlRenderMessage", () => {
  const notify = (method: string, params: unknown) => ({ jsonrpc: "2.0", method, params });
  const send = (params: unknown) => notify("t3/notifications/send-message", params);
  const fill = (params: unknown) => notify("t3/notifications/fill-composer", params);

  it("tells a page's send from a fill", () => {
    expect(readHtmlRenderMessage(send({ text: "1. Scope: small" }))).toEqual({
      text: "1. Scope: small",
      send: true,
    });
    expect(readHtmlRenderMessage(fill({ text: "1. Scope: small" }))).toEqual({
      text: "1. Scope: small",
      send: false,
    });
  });

  it("reads trimmed, non-empty text of a bounded length", () => {
    expect(readHtmlRenderMessage(send({ text: "  1. Scope: small\n" }))?.text).toBe(
      "1. Scope: small",
    );
    expect(readHtmlRenderMessage(send({ text: " \n " }))).toBeUndefined();
    expect(readHtmlRenderMessage(send({ text: 42 }))).toBeUndefined();
    expect(readHtmlRenderMessage(send({ text: "a".repeat(20_000) }))?.text).toHaveLength(20_000);
    expect(readHtmlRenderMessage(send({ text: "a".repeat(20_001) }))).toBeUndefined();
    expect(
      readHtmlRenderMessage({ method: "t3/notifications/send-message", params: { text: "x" } }),
    ).toBeUndefined();
    expect(readHtmlRenderMessage(notify("ui/message", { text: "x" }))).toBeUndefined();
  });
});

describe("readHtmlRenderTextSelection", () => {
  const selected = (params: unknown) => ({
    jsonrpc: "2.0",
    method: "t3/notifications/text-selected",
    params,
  });
  const rect = { x: 10, y: 20, width: 100, height: 18 };

  it("reads the selected text, its surrounding text and its last line", () => {
    expect(
      readHtmlRenderTextSelection(
        selected({ text: "roll-ups", before: "x".repeat(300) + "AI ", after: " of firms", rect }),
      ),
    ).toEqual({ text: "roll-ups", before: "x".repeat(197) + "AI ", after: " of firms", rect });
  });

  it("rejects blank text and malformed geometry", () => {
    expect(
      readHtmlRenderTextSelection(selected({ text: " \n", before: "", after: "", rect })),
    ).toBeUndefined();
    expect(
      readHtmlRenderTextSelection(
        selected({ text: "a", before: "", after: "", rect: { ...rect, x: Number.NaN } }),
      ),
    ).toBeUndefined();
    expect(
      readHtmlRenderTextSelection({ method: "t3/notifications/text-selected", params: {} }),
    ).toBeUndefined();
  });

  it("recognizes selection dismiss notifications and builds highlight/clear messages", () => {
    expect(
      isHtmlRenderSelectionDismiss({
        jsonrpc: "2.0",
        method: "t3/notifications/selection-dismiss",
      }),
    ).toBe(true);
    expect(isHtmlRenderSelectionDismiss({ method: "t3/notifications/selection-dismiss" })).toBe(
      false,
    );
    expect(htmlRenderHighlightSelectionMessage()).toEqual({
      jsonrpc: "2.0",
      method: "t3/notifications/highlight-selection",
    });
    expect(htmlRenderClearSelectionMessage()).toEqual({
      jsonrpc: "2.0",
      method: "t3/notifications/clear-selection",
    });
  });
});

describe("htmlRenderFromToolItem", () => {
  const result = { htmlRender: reference, message: "Rendered above your reply." };

  it("reads the reference from each provider's result envelope", () => {
    for (const [toolName, output] of [
      ["mcp__t3-code__html_render", [{ type: "text", text: JSON.stringify(result) }]],
      ["t3-code.html_render", { structuredContent: result, content: [] }],
      ["t3-code-thread_1_html_render", JSON.stringify(result)],
      ["html_render", result],
      // OpenCode 2 Code Mode reports a script's nested html_render call as one `execute` item.
      ["execute", JSON.stringify(result)],
      // Antigravity runs the `acp-mcp-call` terminal fallback and wraps its stdout.
      [
        "t3-code.html_render",
        {
          output: `Created At: 2026-11-19T02:54:02Z\nCompleted At: 2026-11-19T02:54:02Z\nCommand exited with code 0.\n\nCommand output:\n${JSON.stringify({ content: [], structuredContent: result, isError: false })}\r\n`,
          exit_code: 0,
        },
      ],
    ] as const) {
      expect(htmlRenderFromToolItem({ toolName, output })).toEqual(reference);
    }
  });
});

describe("file preview bridge helpers", () => {
  it("injects the bridge into <head> and keeps inert <template>/<script> tags untouched", () => {
    const withHead = injectFilePreviewBridge(
      "<!doctype html><html><head><title>App</title></head><body>Hi</body></html>",
    );
    expect(withHead).toBe(
      `<!doctype html><html><head>${FILE_PREVIEW_BRIDGE_MARKUP}<title>App</title></head><body>Hi</body></html>`,
    );

    const withoutHead = injectFilePreviewBridge("<!doctype html><html><body>Hi</body></html>");
    expect(withoutHead).toBe(
      `<!doctype html><html><head>${FILE_PREVIEW_BRIDGE_MARKUP}</head><body>Hi</body></html>`,
    );

    const commentedHead = injectFilePreviewBridge(
      "<!doctype html><!-- <head> --><html><head></head><body>Hi</body></html>",
    );
    expect(commentedHead).toBe(
      `<!doctype html><!-- <head> --><html><head>${FILE_PREVIEW_BRIDGE_MARKUP}</head><body>Hi</body></html>`,
    );
  });

  it("parses file preview bridge requests, unwatch notifications, and thread link requests", () => {
    expect(
      readFilePreviewFileRequest({
        jsonrpc: "2.0",
        id: "r1",
        method: "t3/file-preview/read",
        params: { path: "data.json" },
      }),
    ).toEqual({ id: "r1", kind: "read", path: "data.json" });

    expect(
      readFilePreviewFileRequest({
        jsonrpc: "2.0",
        id: "w1",
        method: "t3/file-preview/write",
        params: { path: "data.json", contents: "{}" },
      }),
    ).toEqual({ id: "w1", kind: "write", path: "data.json", contents: "{}" });

    expect(
      readFilePreviewFileRequest({
        jsonrpc: "2.0",
        id: "watch-1",
        method: "t3/file-preview/watch",
        params: { path: "data.json" },
      }),
    ).toEqual({ id: "watch-1", kind: "watch", path: "data.json" });

    expect(
      readFilePreviewFileRequest({
        jsonrpc: "2.0",
        id: "bad-write",
        method: "t3/file-preview/write",
        params: { path: "data.json", contents: 123 },
      }),
    ).toBeUndefined();

    expect(
      readFilePreviewUnwatch({
        jsonrpc: "2.0",
        method: "t3/file-preview/unwatch",
        params: { path: "data.json" },
      }),
    ).toEqual({ path: "data.json" });

    expect(filePreviewFileResult("r1", { exists: true, contents: "{}" })).toEqual({
      jsonrpc: "2.0",
      id: "r1",
      result: { exists: true, contents: "{}" },
    });
    expect(filePreviewFileError("r1", "Denied")).toEqual({
      jsonrpc: "2.0",
      id: "r1",
      error: { code: -32000, message: "Denied" },
    });
    expect(filePreviewFileChangedMessage("data.json", true, "{}")).toEqual({
      jsonrpc: "2.0",
      method: "t3/notifications/file-preview-changed",
      params: { path: "data.json", exists: true, contents: "{}" },
    });

    for (const url of ["https://example.com", "t3-thread://v2/env-1/thread-1"]) {
      expect(
        readHtmlRenderLinkRequest({
          jsonrpc: "2.0",
          id: 1,
          method: "ui/open-link",
          params: { url },
        }),
      ).toEqual({ id: 1, url, metaKey: false, ctrlKey: false });
    }
    expect(
      readHtmlRenderLinkRequest({
        jsonrpc: "2.0",
        id: 2,
        method: "ui/open-link",
        params: { url: "javascript:alert(1)" },
      }),
    ).toBeUndefined();
  });
});
