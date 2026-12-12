import { useBlocker } from "@tanstack/react-router";
import { type Ref, useEffect, useImperativeHandle } from "react";

import { registerSurfaceLeaveGuard } from "~/rightPanelStore";

export function useSwarmLeaveGuard(
  confirmLeaveRef: Ref<() => boolean>,
  threadKey: string,
  surfaceId: string,
  dirty: boolean,
  message: string,
) {
  const confirmLeave = () => !dirty || window.confirm(message);
  useImperativeHandle(confirmLeaveRef, () => confirmLeave, [confirmLeave]);
  useBlocker({
    disabled: !dirty,
    shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname && !confirmLeave(),
    enableBeforeUnload: dirty,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- workspace tabs can unmount this page without router navigation
  useEffect(() => {
    if (dirty) return registerSurfaceLeaveGuard(threadKey, surfaceId, confirmLeave);
  }, [dirty, threadKey, surfaceId, confirmLeave]);
}
