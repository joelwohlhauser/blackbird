import { EnvironmentId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import { render } from "../../../test/render";
import {
  __setClientSettingsForTests,
  getClientSettings,
  updateClientSettings,
} from "../../hooks/useSettings";
import {
  DEFAULT_SIDEBAR_ROW_LAYOUT,
  matchSidebarRowLayoutPreset,
  resolveSidebarRowLayout,
  sidebarRowLayoutForPreset,
  storedSidebarRowLayout,
} from "../sidebar/sidebarRowLayout";

const ENV_ID = EnvironmentId.make("env-preview");

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => ENV_ID,
  useEnvironmentIdentities: () => [
    {
      environmentId: ENV_ID,
      label: "This Mac",
      isPrimary: true,
    } as never,
  ],
  useEnvironmentMachines: () => new Map([[ENV_ID, "laptop" as const]]),
}));
import { SidebarRowLayoutRow } from "./SidebarRowLayoutRow";

// Each test drags the spacer before the project name, which the next one would otherwise start with.
const resetLayout = () =>
  updateClientSettings({ sidebarRowLayout: storedSidebarRowLayout(DEFAULT_SIDEBAR_ROW_LAYOUT) });

describe("SidebarRowLayoutRow", () => {
  it("defaults to 2 rows, switches between 1, 2, and 3 row presets, and renders Issue priority in Customize", async () => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    await using _screen = await render(<SidebarRowLayoutRow />);

    const presetSelect = page.getByRole("combobox", { name: "Sidebar thread row preset" });
    await expect.element(presetSelect).toHaveTextContent("2 rows");

    await userEvent.click(presetSelect);
    await userEvent.click(page.getByRole("option", { name: "1 row" }));
    await expect.element(presetSelect).toHaveTextContent("1 row");
    expect(
      matchSidebarRowLayoutPreset(resolveSidebarRowLayout(getClientSettings().sidebarRowLayout)),
    ).toBe("1");

    await userEvent.click(presetSelect);
    await userEvent.click(page.getByRole("option", { name: "3 rows" }));
    await expect.element(presetSelect).toHaveTextContent("3 rows");
    expect(
      matchSidebarRowLayoutPreset(resolveSidebarRowLayout(getClientSettings().sidebarRowLayout)),
    ).toBe("3");

    await userEvent.click(page.getByRole("button", { name: "Customize" }));
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await expect.element(page.getByText("Issue priority")).toBeVisible();
    await expect.element(page.getByRole("img", { name: "Priority: High" })).toBeVisible();
    await expect.element(page.getByRole("img", { name: "Priority: Urgent" })).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "2 rows" }));
    expect(getClientSettings().sidebarRowLayout).toEqual({});
  });

  it("shows Custom when the layout does not match a preset", async () => {
    const custom = sidebarRowLayoutForPreset("2");
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarRowLayout: storedSidebarRowLayout({
        ...custom,
        keepLines: ["middle", "bottom"],
      }),
    });

    await using _screen = await render(<SidebarRowLayoutRow />);

    await expect
      .element(page.getByRole("combobox", { name: "Sidebar thread row preset" }))
      .toHaveTextContent("Custom");
  });

  // A release outside the dialog leaves its outside-press handler armed, and the next click inside
  // closes the dialog.
  it("releases a dragged layout item inside the dialog", async () => {
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarRowLayout: storedSidebarRowLayout(sidebarRowLayoutForPreset("3")),
    });
    // At the default narrow viewport the overlay ends up away from the pointer, so the release
    // never lands on it.
    await page.viewport(1280, 900);
    await using screen = await render(<SidebarRowLayoutRow />);
    await userEvent.click(screen.getByRole("button", { name: "Customize" }));
    const dialog = page.getByRole("dialog", { name: "Sidebar thread rows" });
    await expect.element(dialog).toBeVisible();

    const releases: EventTarget[] = [];
    const record = (event: MouseEvent) => {
      if (event.target) releases.push(event.target);
    };
    document.addEventListener("mouseup", record, true);
    try {
      await userEvent.dragAndDrop(
        dialog.getByRole("button", { name: "Move Spacer" }).first(),
        dialog.getByRole("button", { name: "Move Project name" }),
        { steps: 10 },
      );
    } finally {
      document.removeEventListener("mouseup", record, true);
    }

    const topLine = [
      ...dialog.element().querySelectorAll<HTMLElement>("[data-layout-item-line=top]"),
    ];
    expect(topLine.map((item) => item.dataset.layoutKey)).toEqual([
      "projectIcon",
      "issuePriority",
      "spacer-0",
      "projectName",
      "time",
    ]);
    expect(releases).toHaveLength(1);
    expect(dialog.element().contains(releases[0] as Node)).toBe(true);
  });

  it("drops at the release point when the last move has not rendered yet", async () => {
    await page.viewport(1280, 900);
    await resetLayout();
    await using screen = await render(<SidebarRowLayoutRow />);
    await userEvent.click(screen.getByRole("button", { name: "Customize" }));
    const dialog = page.getByRole("dialog", { name: "Sidebar thread rows" });
    await expect.element(dialog).toBeVisible();

    const center = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    };
    const spacerChip = dialog.getByRole("button", { name: "Move Spacer" }).first();
    const spacer = spacerChip.element();
    const from = center(spacer);
    const to = center(dialog.getByRole("button", { name: "Move Project name" }).element());
    const pointer = (type: string, point: { x: number; y: number }, buttons: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerId: 1,
        button: 0,
        buttons,
        clientX: point.x,
        clientY: point.y,
      });

    spacer.dispatchEvent(pointer("pointerdown", from, 1));
    spacer.dispatchEvent(pointer("pointermove", { x: from.x - 10, y: from.y }, 1));
    await expect.element(spacerChip).toHaveAttribute("aria-pressed", "true");
    // Move and release in one task, so no render reports the move before the drop.
    const under = document.elementFromPoint(to.x, to.y)!;
    under.dispatchEvent(pointer("pointermove", to, 1));
    under.dispatchEvent(pointer("pointerup", to, 0));

    await vi.waitFor(() => {
      const topLine = [
        ...dialog.element().querySelectorAll<HTMLElement>("[data-layout-item-line=top]"),
      ];
      expect(topLine.map((item) => item.dataset.layoutKey)).toEqual([
        "projectIcon",
        "issuePriority",
        "spacer-0",
        "projectName",
        "time",
      ]);
    });
  });
});
