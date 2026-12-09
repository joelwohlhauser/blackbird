import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { Sidebar, SidebarProvider, SidebarTrigger } from "./sidebar";

const collapsedSidebarUi = (transientOpen: boolean) => (
  <SidebarProvider defaultOpen={false}>
    <Sidebar transientOpen={transientOpen}>
      <button data-testid="sidebar-control">Thread</button>
    </Sidebar>
  </SidebarProvider>
);

describe("transient sidebar reveal", () => {
  it("keeps a revealed off-canvas sidebar interactive while its layout stays collapsed", async () => {
    await page.viewport(1280, 900);
    await using screen = await render(collapsedSidebarUi(true));
    const sidebar = screen.container.querySelector<HTMLElement>('[data-slot="sidebar"]')!;
    const control = screen.container.querySelector<HTMLElement>('[data-testid="sidebar-control"]')!;

    expect(sidebar.dataset.state).toBe("collapsed");
    expect(sidebar.dataset.transientOpen).toBe("true");
    expect(sidebar.inert).toBe(false);
    control.focus();
    expect(document.activeElement).toBe(control);

    await screen.rerender(collapsedSidebarUi(false));

    expect(sidebar.dataset.transientOpen).toBeUndefined();
    expect(sidebar.inert).toBe(true);
  });
});

it("restores collapsed and expanded desktop state after remounting", async () => {
  await page.viewport(1280, 800);
  const storageKey = "sidebar_persistence_test";
  localStorage.removeItem(storageKey);
  const layout = () => (
    <SidebarProvider storageKey={storageKey}>
      <SidebarTrigger />
    </SidebarProvider>
  );
  {
    await using screen = await render(layout(), { router: false /* no routes involved */ });
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(trigger);
    await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  }
  {
    await using screen = await render(layout(), { router: false /* no routes involved */ });
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(trigger);
  }
  await using screen = await render(layout(), { router: false /* no routes involved */ });
  await expect
    .element(screen.getByRole("button", { name: "Toggle Sidebar" }))
    .toHaveAttribute("aria-pressed", "true");
  localStorage.removeItem(storageKey);
});
