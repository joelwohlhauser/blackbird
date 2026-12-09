import {
  type EnvironmentId,
  type ProjectId,
  type ProjectScript,
  type ThreadId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { T, Var } from "gt-react";
import { memo, type ReactNode } from "react";
import ProjectScriptsControl, {
  type NewProjectScriptInput,
  type ProjectScriptActionResult,
} from "../ProjectScriptsControl";
import { Badge } from "../ui/badge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useT3ProjectFileState } from "~/hooks/useT3ProjectFileScripts";
import { cn } from "~/lib/utils";
import { isElectron } from "../../env";
import { ChatNotificationToggle } from "./ChatNotificationToggle";
import { ChatPreviewControl } from "./ChatPreviewControl";
import { GuestShareIndicator } from "./GuestShareControls";

interface ChatHeaderProps {
  activeThreadEnvironmentId: EnvironmentId;
  activeThreadId: ThreadId;
  activeThreadProjectId: ProjectId;
  activeThreadLinkOrigin?: string | null | undefined;
  isServerThread: boolean;
  pullRequests: ReadonlyArray<ThreadPullRequestLink>;
  activeProjectCwd: string | null;
  activeProjectScripts: ReadonlyArray<ProjectScript> | undefined;
  showProjectActions: boolean;
  preferredScriptId: string | null;
  rightPanelOpen: boolean;
  /** Leading header content: the main-area tab strip with the chat tab. */
  leading: ReactNode;
  onRunProjectScript: ((script: ProjectScript) => void) | undefined;
  onAddProjectScript: (input: NewProjectScriptInput) => Promise<ProjectScriptActionResult>;
  onUpdateProjectScript: (
    scriptId: string,
    input: NewProjectScriptInput,
  ) => Promise<ProjectScriptActionResult>;
  onDeleteProjectScript: (scriptId: string) => Promise<ProjectScriptActionResult>;
}

export const ChatHeader = memo(function ChatHeader({
  activeThreadEnvironmentId,
  activeThreadId,
  activeThreadProjectId,
  activeThreadLinkOrigin,
  isServerThread,
  pullRequests,
  activeProjectCwd,
  activeProjectScripts,
  showProjectActions,
  preferredScriptId,
  rightPanelOpen,
  leading,
  onRunProjectScript,
  onAddProjectScript,
  onUpdateProjectScript,
  onDeleteProjectScript,
}: ChatHeaderProps) {
  const fileScripts = useT3ProjectFileState(
    activeThreadEnvironmentId,
    activeProjectScripts ? activeProjectCwd : null,
  ).scripts;
  return (
    <div className="@container/header-actions flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden sm:gap-3">
        {leading}
      </div>
      <div
        data-chat-header-actions
        className={cn(
          "flex shrink-0 items-center justify-end gap-2 @3xl/header-actions:gap-3",
          rightPanelOpen ? "pr-16" : "pr-24",
        )}
      >
        {pullRequests.length > 0 ? (
          <ChatPreviewControl
            threadRef={scopeThreadRef(activeThreadEnvironmentId, activeThreadId)}
            projectId={activeThreadProjectId}
            pullRequests={pullRequests}
          />
        ) : null}
        {showProjectActions && activeProjectScripts ? (
          <ProjectScriptsControl
            environmentId={activeThreadEnvironmentId}
            scripts={activeProjectScripts}
            fileScripts={fileScripts}
            preferredScriptId={preferredScriptId}
            onRunScript={onRunProjectScript}
            onAddScript={onAddProjectScript}
            onUpdateScript={onUpdateProjectScript}
            onDeleteScript={onDeleteProjectScript}
          />
        ) : null}
        {activeThreadLinkOrigin ? (
          <SharedTooltipTrigger
            render={<Badge variant="info" size="sm" />}
            label={
              <T>
                Started by an agent on <Var>{activeThreadLinkOrigin}</Var> through a linked
                environment.
              </T>
            }
          >
            <T>
              From <Var>{activeThreadLinkOrigin}</Var>
            </T>
          </SharedTooltipTrigger>
        ) : null}
        {isServerThread ? (
          <GuestShareIndicator
            threadRef={scopeThreadRef(activeThreadEnvironmentId, activeThreadId)}
          />
        ) : null}
        {isElectron ? (
          <ChatNotificationToggle
            threadRef={scopeThreadRef(activeThreadEnvironmentId, activeThreadId)}
          />
        ) : null}
      </div>
    </div>
  );
});
