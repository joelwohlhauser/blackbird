import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChartNoAxesColumnIcon,
  CoffeeIcon,
  SettingsIcon,
} from "lucide-react";
import type { DesktopAwakeState } from "@t3tools/contracts";
import type { ReactNode, Ref } from "react";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { memo } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";

import { useAtomValue } from "@effect/atom-react";
import { useFailedScheduledTaskCount } from "../../hooks/useFailedScheduledTaskCount";
import { useClientSettings, useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { useDesktopAwakeState } from "../../lib/desktopAwake";
import { shortcutLabelForCommand } from "../../keybindings";
import {
  navigateHistory,
  useCanNavigateHistory,
  type HistoryDirection,
} from "../../navigationHistory";
import { hasMcpFailuresAtom } from "../../state/presentation";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { cn } from "../../lib/utils";
import { useIssuesSupported, usePullRequestsSupported } from "../../state/environments";
import {
  resolveEnvironmentIdentificationPillLabel,
  resolveSidebarStageBackdropVariant,
  SidebarStageBackdrop,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebarMobile,
} from "../ui/sidebar";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { IssueGlyph } from "../issue/issuePresentation";
import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";
import { SidebarHostPressureWarning } from "./SidebarHostPressureWarning";
import { SidebarProviderUpdatePill } from "./SidebarProviderUpdatePill";
import { SidebarUpdateArchitectureWarning, SidebarUpdatePill } from "./SidebarUpdatePill";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { observeResize } from "~/lib/observeResize";
import type { MessageResolver } from "~/i18n/messages";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isElectron,
}: {
  isElectron: boolean;
}) {
  const stageLabel = useEnvironmentStageLabel();
  const environmentIdentificationMode = useEnvironmentIdentificationMode();
  const gt = useGT();
  const backdropVariant = resolveSidebarStageBackdropVariant(
    stageLabel,
    environmentIdentificationMode,
  );
  const pillLabel =
    environmentIdentificationMode === "pill"
      ? resolveEnvironmentIdentificationPillLabel(stageLabel)
      : null;

  return (
    <div
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-2 pr-2",
        isElectron && "drag-region",
      )}
    >
      {backdropVariant ? <SidebarStageBackdrop variant={backdropVariant} /> : null}
      <div className="relative top-[calc(var(--workspace-controls-top)-env(safe-area-inset-top))] z-10 ml-[calc(var(--workspace-controls-left)-env(safe-area-inset-left))] flex shrink-0 items-center md:hidden">
        <SidebarTrigger
          variant={backdropVariant ? "media-navigation" : "ghost"}
          className="relative top-auto translate-y-0"
          aria-label={gt`Toggle main sidebar`}
        />
      </div>
      <div className="relative z-10 flex h-8 min-w-0 flex-1 items-center overflow-hidden py-0.5 md:pl-(--workspace-titlebar-content-left)">
        {pillLabel ? (
          <div className="ml-1 flex h-7 items-center">
            <Badge data-environment-identification="pill" size="sm" variant="secondary">
              {pillLabel}
            </Badge>
          </div>
        ) : null}
      </div>
      {isElectron ? (
        <div className="relative z-10 hidden shrink-0 items-center md:flex">
          <HistoryNavigationButton direction="back" onBackdrop={backdropVariant !== null} />
          <HistoryNavigationButton direction="forward" onBackdrop={backdropVariant !== null} />
        </div>
      ) : null}
    </div>
  );
});

export function SidebarControlsWidthProbe({
  isElectron,
  onWidthChange,
}: {
  isElectron: boolean;
  onWidthChange: (width: number) => void;
}) {
  const observeWidth = (probe: HTMLDivElement) => {
    return observeResize(probe, ([entry]) => {
      if (entry) onWidthChange(entry.borderBoxSize[0]?.inlineSize ?? probe.offsetWidth);
    });
  };

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none invisible fixed top-0 left-0 flex w-max gap-2 border-r border-transparent pr-2"
      ref={observeWidth}
    >
      <div className="ml-[var(--workspace-titlebar-content-left)]" />
      {isElectron ? <div className="w-[calc(2*var(--workspace-titlebar-control-size))]" /> : null}
    </div>
  );
}

function HistoryNavigationButton({
  direction,
  onBackdrop,
}: {
  direction: HistoryDirection;
  onBackdrop: boolean;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const enabled = useCanNavigateHistory(direction);
  const gt = useGT();
  const label = direction === "back" ? gt`Go back` : gt`Go forward`;
  const shortcutLabel = shortcutLabelForCommand(
    keybindings,
    direction === "back" ? "navigation.back" : "navigation.forward",
  );
  const Icon = direction === "back" ? ArrowLeftIcon : ArrowRightIcon;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          aria-label={label}
          className={cn(
            "[-webkit-app-region:no-drag]",
            onBackdrop && "relative top-auto translate-y-0",
          )}
          disabled={!enabled}
          onClick={() => navigateHistory(direction)}
          size="icon-sm"
          variant={onBackdrop ? "media-navigation" : "ghost"}
        />
      }
      label={
        <>
          {label}
          {shortcutLabel ? ` (${shortcutLabel})` : ""}
        </>
      }
      side="bottom"
    >
      <Icon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

function awakeLabel(
  state: DesktopAwakeState,
  enabled: boolean,
  always: boolean,
  resolve: MessageResolver,
) {
  if (state.level === "full") {
    return state.lowPower
      ? resolve(msg("Keeping the Mac awake in Low Power Mode"))
      : resolve(msg("Keeping the Mac awake"));
  }
  if (state.level === "base") {
    return resolve(msg("Keeping the Mac from idle-sleeping while agents work"));
  }
  if (state.message) return state.message;
  if (!state.installed || !enabled) return resolve(msg("Not keeping the Mac awake"));
  return always
    ? resolve(msg("Keep awake is on"))
    : resolve(msg("Keep awake starts when agents work"));
}

function SidebarUtilityItem({
  icon,
  label,
  onClick,
  badgeCount,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  badgeCount?: number;
}) {
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton aria-label={label} onClick={onClick} size="icon">
            {icon}
          </SidebarMenuButton>
        }
        label={label}
      />
      {badgeCount !== undefined && badgeCount > 0 ? (
        <span
          aria-hidden="true"
          data-failed-scheduled-tasks-badge={badgeCount}
          className="pointer-events-none absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-destructive px-1 text-3xs leading-none font-semibold text-white tabular-nums"
        >
          {badgeCount > 9 ? "9+" : badgeCount}
        </span>
      ) : null}
    </SidebarMenuItem>
  );
}

const SidebarUtilityMenu = memo(function SidebarUtilityMenu({
  followsSpaces,
}: {
  followsSpaces: boolean;
}) {
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const gt = useGT();
  const resolve = useMessages();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const isOnUtilityPage = useLocation({
    select: (location) => isSidebarUtilityPage(location.pathname),
  });
  const workListLinksEnabled = useClientSettings(
    (settings) => settings.sidebarWorkListLinksEnabled,
  );
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  const pullRequestsSupported = usePullRequestsSupported();
  const [awakeState] = useDesktopAwakeState();
  const awakeEnabled = useClientSettings((settings) => settings.awakeEnabled);
  const awakeAlways = useClientSettings((settings) => settings.awakeAlways);
  const issuesSupported = useIssuesSupported();
  const failedScheduledTasks = useFailedScheduledTaskCount();
  const settingsLabel =
    failedScheduledTasks > 0
      ? gt`Settings (${plural(
          { count: failedScheduledTasks },
          {
            one: part`${{ count: failedScheduledTasks }} failed scheduled task`,
            other: part`${{ count: failedScheduledTasks }} failed scheduled tasks`,
          },
        )})`
      : gt`Settings`;
  const [hiddenEntries] = useHiddenNavigationEntries();
  const closeMobileSidebar = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
  };
  const handlePullRequestsClick = () => {
    closeMobileSidebar();
    void navigate({
      to: "/pull-requests",
      search: readPullRequestListPreferences(),
    });
  };
  const handleIssuesClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/issues", search: readIssueListPreferences() });
  };
  const handleSettingsClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/settings" });
  };

  const handleAwakeClick = () => {
    closeMobileSidebar();
    void navigate({ to: "/settings/awake" });
  };

  const handleUsageClick = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
    void navigate({ to: "/usage" });
  };

  const handleBackClick = () => {
    closeMobileSidebar();
    void navigateToMainApp();
  };

  return (
    <SidebarMenu
      className={cn("flex-row items-center", followsSpaces && "[&>li]:ml-0")}
      size={followsSpaces ? "compact" : "default"}
    >
      {isOnUtilityPage ? (
        <SidebarMenuItem className="min-w-fit flex-1">
          <SidebarMenuButton onClick={handleBackClick}>
            <ArrowLeftIcon />
            <span>
              <T>Back</T>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ) : (
        <>
          <SidebarUtilityItem
            icon={
              <>
                <SettingsIcon />
                {hasMcpFailures ? (
                  <span
                    aria-hidden
                    className="absolute right-1 top-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"
                  />
                ) : null}
              </>
            }
            label={settingsLabel}
            onClick={handleSettingsClick}
          />
          {workListLinksEnabled &&
          pullRequestsSupported &&
          !hiddenEntries.includes("pullRequests") ? (
            <SidebarUtilityItem
              icon={<PullRequestGlyph.pullRequest />}
              label={gt`Pull requests`}
              onClick={handlePullRequestsClick}
            />
          ) : null}
          {workListLinksEnabled && issuesSupported && !hiddenEntries.includes("issues") ? (
            <SidebarUtilityItem
              icon={<IssueGlyph.issue />}
              label={gt({ context: "sidebar link to the list of issues" })`Issues`}
              onClick={handleIssuesClick}
            />
          ) : null}
          {!hiddenEntries.includes("usage") ? (
            <SidebarUtilityItem
              icon={<ChartNoAxesColumnIcon />}
              label={gt`Usage`}
              onClick={handleUsageClick}
            />
          ) : null}
          {awakeState?.supported ? (
            <SidebarUtilityItem
              icon={
                <CoffeeIcon
                  className={cn(
                    awakeEnabled && "text-info-foreground",
                    awakeState.level === "off" && "opacity-50",
                  )}
                />
              }
              label={awakeLabel(awakeState, awakeEnabled, awakeAlways, resolve)}
              onClick={handleAwakeClick}
            />
          ) : null}
        </>
      )}
      {followsSpaces ? null : <SidebarThreadUndoNotice />}
      <SidebarUpdatePill />
      {followsSpaces ? (
        <SidebarThreadUndoNotice className="-mr-8 min-w-8 [[data-update-capsule]~&]:grow-0" />
      ) : null}
      <SidebarHostPressureWarning />
    </SidebarMenu>
  );
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter({
  showsSpaces,
  spacesSlotRef,
}: {
  showsSpaces: boolean;
  spacesSlotRef: Ref<HTMLDivElement>;
}) {
  return (
    <SidebarFooter className="@container">
      {/* Half the footer's gap: the icon buttons below already have space above their icons. */}
      <div className="-mb-1 flex flex-col gap-2 empty:hidden">
        <SidebarProviderUpdatePill />
        <SidebarUpdateArchitectureWarning />
      </div>
      {showsSpaces ? (
        <div className="flex flex-wrap items-center gap-y-1 overflow-x-clip">
          <div className="relative flex min-w-0 flex-auto items-center pr-8 after:absolute after:-right-1 after:h-4 after:w-px after:bg-sidebar-border">
            <SidebarUtilityMenu followsSpaces />
          </div>
          <div ref={spacesSlotRef} className="ml-auto max-w-full shrink-0 pl-2" />
        </div>
      ) : (
        <SidebarUtilityMenu followsSpaces={false} />
      )}
    </SidebarFooter>
  );
});
