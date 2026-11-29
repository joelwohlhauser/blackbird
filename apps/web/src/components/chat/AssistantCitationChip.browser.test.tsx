import { type AssistantCitation, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import "~/index.css";
import { act, render } from "../../../test/render";
import { chooseAudioDestination, chooseTranscriptCleanup } from "../../speech/voiceConsent";

const mocks = vi.hoisted(() => ({
  observeSource: vi.fn(),
  dispose: vi.fn(),
  transcribeCalls: 0,
  transcript: null as Promise<string> | null,
}));
const environment = vi.hoisted(() => ({
  environmentId: "environment",
  serverConfig: {
    environment: { capabilities: { voiceTranscription: true, cloudVoiceTranscription: false } },
  },
}));
const preparedConnection = vi.hoisted(() => ({
  environmentId: "environment",
  label: "environment",
}));
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  usePreparedConnection: ((environmentId: string | null) =>
    environmentId === preparedConnection.environmentId
      ? Option.some(preparedConnection)
      : Option.none()) as never,
}));
vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironment: ((environmentId: string | null) =>
    environmentId === environment.environmentId ? environment : null) as never,
}));
vi.mock(import("../../speech/runEnvironmentSpeech"), () => ({
  runEnvironmentSpeech: Effect.runPromise as never,
}));
vi.mock(import("@t3tools/client-runtime/voice-input"), async (importOriginal) => ({
  ...(await importOriginal()),
  getEnvironmentSpeechStatus: (() =>
    Effect.succeed({
      supported: true,
      state: "ready",
      modelId: "test-model",
      model: "Test",
      size: 1,
      supportsStreaming: false,
      supportsTranslation: false,
      acceleration: "auto",
      benchmarkTier: "accelerated",
      modelUnloadTimeout: "min_15",
      gpuDevices: [],
    })) as never,
}));
vi.mock(import("../../speech/browserVoiceInput"), () => ({
  createAppleSpeechVoiceInputPlatform: vi.fn() as never,
  createBrowserVoiceInputPlatform: (() => ({
    recorder: {
      uri: "blob:recording",
      prepareToRecordAsync: async () => {},
      record() {},
      stop: async () => {},
    },
    transcriber: {
      prepare: async () => ({
        locale: "en",
        transcribe: async () => {
          mocks.transcribeCalls += 1;
          return mocks.transcript ?? "dictated comment";
        },
      }),
    },
    cancelRecording() {},
    deleteRecording() {},
  })) as never,
}));
vi.mock(import("./AssistantCitationSource"), async (importOriginal) => ({
  ...(await importOriginal()),
  observeAssistantCitationCommentSource: mocks.observeSource,
}));
vi.mock(import("@tanstack/react-router"), async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: () => vi.fn(),
  Link: (({ children }: { children: ReactNode }) => <a>{children}</a>) as never,
}));

import { AssistantCitationChip } from "./AssistantCitationChip";

const citation = {
  version: 1 as const,
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make("source"),
  text: "hello",
  start: 0,
  end: 5,
  prefix: "",
  suffix: "",
};

// The mocked source observer is shared, so every test starts by resetting it.
function setup() {
  mocks.observeSource.mockReset().mockReturnValue(mocks.dispose);
  mocks.dispose.mockClear();
}

function useDictation() {
  chooseAudioDestination({ kind: "environment", environmentId: citation.environmentId });
  chooseTranscriptCleanup(false);
  mocks.transcribeCalls = 0;
  mocks.transcript = null;
}

function mount(onSave: () => boolean, chipCitation: AssistantCitation = citation) {
  function Composer() {
    const [open, setOpen] = useState(true);
    return (
      <AssistantCitationChip
        citation={chipCitation}
        commentEditor={{ open, onOpenChange: setOpen, onSave }}
      />
    );
  }
  return render(
    <>
      <Composer />
      <button type="button">Outside</button>
    </>,
  );
}

const textarea = () =>
  document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment on selected text"]');

async function typeComment(value: string) {
  const input = textarea()!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      value,
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("citation comment copy shortcut", () => {
  it("copies the quote and closes when the comment is empty", async () => {
    setup();
    using writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await using _screen = await mount(() => true);
    await vi.waitFor(() => expect(document.activeElement).toBe(textarea()));

    await userEvent.keyboard("{ControlOrMeta>}c{/ControlOrMeta}");

    expect(writeText).toHaveBeenCalledWith("hello");
    await vi.waitFor(() => expect(textarea()).toBeNull());
  });

  it("keeps a typed comment", async () => {
    setup();
    using writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await using _screen = await mount(() => true);
    await typeComment("keep this");
    textarea()!.focus();

    await userEvent.keyboard("{ControlOrMeta>}c{/ControlOrMeta}");

    expect(writeText).not.toHaveBeenCalled();
    expect(textarea()?.value).toBe("keep this");
  });
});

describe("citation comment caret", () => {
  it("opens a saved comment with the caret after its end, scrolled into view", async () => {
    setup();
    const comment = `${"line\n".repeat(40)}end`;
    await using _screen = await mount(
      vi.fn(() => true),
      { ...citation, comment },
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(textarea()));
    const input = textarea()!;

    expect(input.scrollHeight).toBeGreaterThan(input.clientHeight);
    expect(input.scrollTop).toBe(input.scrollHeight - input.clientHeight);
    await userEvent.keyboard("!");
    expect(input.value).toBe(`${comment}!`);
  });

  it("saves with Tab then Enter after typing a comment", async () => {
    setup();
    const onSave = vi.fn(() => true);
    await using _screen = await mount(onSave);
    await vi.waitFor(() => expect(document.activeElement).toBe(textarea()));

    await userEvent.keyboard("agreed");
    await userEvent.keyboard("{Tab}");
    await userEvent.keyboard("{Enter}");

    expect(onSave).toHaveBeenCalledWith("agreed");
  });
});

describe("citation comment popup position", () => {
  it("opens at its anchor instead of sliding in from the window corner", async () => {
    setup();
    await using _screen = await mount(() => true);
    const positioner = () =>
      document.querySelector<HTMLElement>('[data-slot="popover-positioner"]');
    await vi.waitFor(() => expect(positioner()?.style.opacity).not.toBe("0"));

    const moves = positioner()!
      .getAnimations()
      .filter(
        (animation) =>
          animation instanceof CSSTransition &&
          ["transform", "top", "left"].includes(animation.transitionProperty),
      );
    expect(moves).toEqual([]);
  });
});

describe("citation comment dictation", () => {
  async function startDictation(onSave: () => boolean) {
    setup();
    useDictation();
    const screen = await mount(onSave);
    await page.getByRole("button", { name: "Start voice input" }).click();
    await expect.element(page.getByRole("button", { name: "Finish voice input" })).toBeVisible();
    return screen;
  }

  it("keeps the dictation when the box is clicked away while recording", async () => {
    const onSave = vi.fn(() => true);
    await using _screen = await startDictation(onSave);

    await page.getByRole("button", { name: "Outside" }).click();

    await vi.waitFor(() => expect(onSave).toHaveBeenCalledWith("dictated comment"));
  });

  it("keeps the dictation when the box is clicked away while transcribing", async () => {
    const onSave = vi.fn(() => true);
    await using _screen = await startDictation(onSave);
    let finish!: (text: string) => void;
    mocks.transcript = new Promise((resolve) => (finish = resolve));
    await page.getByRole("button", { name: "Finish voice input" }).click();
    await vi.waitFor(() => expect(mocks.transcribeCalls).toBe(1));

    await page.getByRole("button", { name: "Outside" }).click();
    finish("dictated comment");

    await vi.waitFor(() => expect(onSave).toHaveBeenCalledWith("dictated comment"));
  });
});
