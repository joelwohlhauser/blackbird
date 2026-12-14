import {
  GitCommandError,
  type EnvironmentId,
  type EnvironmentMachineKind,
  type VcsRef,
  type ProjectId,
  type WorktreeSubmodules,
} from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { ThreadStructureRuntime } from "@t3tools/client-runtime/state/shell";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";
import { refSearchMatches, sanitizeNewRefName } from "@t3tools/shared/git";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import { toSortableTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { m, type MessageResolver } from "../i18n/messages";
import { deriveCanInterruptRunningThread } from "../session-logic";
export { deriveLocalBranchNameFromRemoteRef, sanitizeNewRefName } from "@t3tools/shared/git";

const isGitCommandError = Schema.is(GitCommandError);

// A toast clamps to a few lines, so Git failures show their sanitized detail
// rather than the message's operation and cwd prefix.
export function toBranchActionErrorMessage(error: unknown): string {
  if (isGitCommandError(error)) {
    return error.reason === undefined ? error.detail : `${error.detail} (${error.reason})`;
  }
  return thrownErrorMessage(error, m) ?? m(msg("An error occurred."));
}

export interface EnvironmentOption {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  label: string;
  isPrimary: boolean;
  pinned?: boolean;
  machine: EnvironmentMachineKind;
}

/** "Add to another machine" stays muted until hovered: easy to find, quieter than the machines. */
export const ADD_TO_MACHINE_LABEL_CLASS =
  "flex min-w-0 items-center gap-1.5 opacity-55 in-data-highlighted:opacity-100 in-data-popup-open:opacity-100";

export const EnvMode = Schema.Literals([
  "local",
  "worktree-reuse",
  "worktree-existing",
  "worktree",
]);
export type EnvMode = typeof EnvMode.Type;

const GENERIC_LOCAL_ENVIRONMENT_LABELS = new Set(["local", "local environment"]);

function normalizeDisplayLabel(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

export function resolveEnvironmentOptionLabel(
  input: {
    isPrimary: boolean;
    environmentId: EnvironmentId;
    runtimeLabel?: string | null;
    savedLabel?: string | null;
  },
  resolve: MessageResolver = m,
): string {
  const runtimeLabel = normalizeDisplayLabel(input.runtimeLabel);
  const savedLabel = normalizeDisplayLabel(input.savedLabel);

  if (input.isPrimary) {
    const preferredLocalLabel = [runtimeLabel, savedLabel].find((label) => {
      if (!label) return false;
      return !GENERIC_LOCAL_ENVIRONMENT_LABELS.has(label.toLowerCase());
    });
    return preferredLocalLabel ?? resolve(msg("This device"));
  }

  return runtimeLabel ?? savedLabel ?? input.environmentId;
}

export function shouldShowEnvironmentIndicator(input: {
  activeEnvironment: Pick<EnvironmentOption, "isPrimary"> | null;
  canPickEnvironment: boolean;
}): boolean {
  if (input.canPickEnvironment) return true;
  return input.activeEnvironment !== null && !input.activeEnvironment.isPrimary;
}

/** Whether a new thread here may choose between Current checkout and New worktree. */
export function offersWorkspaceModes(input: {
  isScratchProject: boolean;
  isGitRepo: boolean;
  tracksGitRepositories: boolean;
}): boolean {
  // No project never has git, even while its status loads and isGitRepo still assumes it does.
  return !input.isScratchProject && (input.isGitRepo || input.tracksGitRepositories);
}

export function shouldShowComposerContextStrip(input: {
  isDraftHeroState: boolean;
  persistInActiveThreads: boolean;
  hasActiveProject: boolean;
  isGitRepo: boolean;
  showEnvironmentIndicator: boolean;
}): boolean {
  // A new thread always shows the strip, since it names the permissions the first send uses.
  return (
    input.hasActiveProject &&
    (input.isDraftHeroState ||
      (input.persistInActiveThreads && (input.isGitRepo || input.showEnvironmentIndicator)))
  );
}

// Hysteresis prevents labels and icons from flapping at the width boundary.
const CONTEXT_STRIP_COMPACT_EXPAND_HYSTERESIS_PX = 16;

export function resolveContextStripLabelsCompact(input: {
  compact: boolean;
  neededWidth: number;
  availableWidth: number;
}): boolean {
  return input.compact
    ? input.neededWidth > input.availableWidth - CONTEXT_STRIP_COMPACT_EXPAND_HYSTERESIS_PX
    : input.neededWidth > input.availableWidth;
}

export function resolveEnvModeLabel(mode: EnvMode, resolve: MessageResolver = m): string {
  if (mode === "worktree-reuse") return resolve(msg("Existing worktree"));
  if (mode === "worktree-existing") return resolve(msg("New worktree"));
  return mode === "worktree"
    ? resolve(msg("New worktree & branch"))
    : resolve(msg("Current checkout"));
}

export function isNewWorktreeEnvMode(mode: EnvMode): boolean {
  return mode === "worktree-existing" || mode === "worktree";
}

export function createsNewWorktreeBranch(mode: EnvMode): boolean {
  return mode === "worktree";
}

export function reusesExistingWorktree(mode: EnvMode): boolean {
  return mode === "worktree-reuse";
}

export interface ExistingWorktreeOption {
  branch: string;
  label: string;
  path: string;
  value: string;
}

export function resolveExistingWorktreeOptions(
  refs: ReadonlyArray<VcsRef>,
  projectCwd: string,
): ExistingWorktreeOption[] {
  const normalizedProjectCwd = projectCwd.replace(/[\\/]+$/u, "");
  const byPath = new Map<string, ExistingWorktreeOption>();
  for (const ref of refs) {
    if (ref.isRemote || !ref.worktreePath) continue;
    const normalizedPath = ref.worktreePath.replace(/[\\/]+$/u, "");
    if (normalizedPath === normalizedProjectCwd || byPath.has(normalizedPath)) continue;
    byPath.set(normalizedPath, {
      branch: ref.name,
      label: ref.name,
      path: ref.worktreePath,
      value: ref.worktreePath,
    });
  }
  return [...byPath.values()].toSorted((left, right) => left.branch.localeCompare(right.branch));
}

export type LinearIssueWorkspace =
  | { readonly _tag: "reuse"; readonly branch: string; readonly worktreePath: string }
  | { readonly _tag: "local"; readonly branch: string }
  | { readonly _tag: "existing"; readonly branch: string }
  | { readonly _tag: "new"; readonly newBranchName: string };

export function resolveLinearIssueWorkspace(input: {
  readonly refs: ReadonlyArray<VcsRef>;
  readonly projectCwd: string;
  readonly branchName: string;
}): LinearIssueWorkspace {
  const normalizedProjectCwd = input.projectCwd.replace(/[\\/]+$/u, "");
  const local = input.refs.find((ref) => !ref.isRemote && ref.name === input.branchName);
  if (local?.worktreePath) {
    return local.worktreePath.replace(/[\\/]+$/u, "") === normalizedProjectCwd
      ? { _tag: "local", branch: local.name }
      : { _tag: "reuse", branch: local.name, worktreePath: local.worktreePath };
  }
  if (local) return { _tag: "existing", branch: local.name };
  const remotes = input.refs.filter(
    (ref) =>
      ref.isRemote &&
      ref.remoteName !== undefined &&
      ref.name === `${ref.remoteName}/${input.branchName}`,
  );
  const remote = remotes.find((ref) => ref.remoteName === "origin") ?? remotes[0];
  if (remote) return { _tag: "existing", branch: remote.name };
  return { _tag: "new", newBranchName: input.branchName };
}

export function filterExistingWorktreeOptions(
  worktrees: ReadonlyArray<ExistingWorktreeOption>,
  query: string,
): ExistingWorktreeOption[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (normalizedQuery.length === 0) return [...worktrees];
  return worktrees.filter(
    (worktree) =>
      worktree.branch.toLowerCase().includes(normalizedQuery) ||
      worktree.path.toLowerCase().includes(normalizedQuery),
  );
}

export function resolveExistingWorktreeSelectorState(
  input: {
    hasData: boolean;
    isPending: boolean;
    error: string | null;
    worktreeCount: number;
  },
  resolve: MessageResolver = m,
): {
  isInitialLoadPending: boolean;
  placeholder: string;
} {
  const isInitialLoadPending = input.isPending && !input.hasData;
  const placeholder =
    input.worktreeCount > 0
      ? resolve(msg("Select worktree"))
      : isInitialLoadPending
        ? resolve(msg("Loading worktrees…"))
        : input.error
          ? resolve(msg("Could not load worktrees"))
          : resolve(msg("No existing worktrees"));
  return { isInitialLoadPending, placeholder };
}

export function validateNewWorktreeBranchName(value: string): string | null {
  const branchName = value.trim();
  if (branchName.length === 0) {
    return m(msg("Enter a new branch name before creating the worktree."));
  }
  const hasInvalidComponent = branchName
    .split("/")
    .some(
      (component) =>
        component.length === 0 || component.startsWith(".") || component.endsWith(".lock"),
    );
  if (
    branchName === "@" ||
    branchName.startsWith("-") ||
    branchName.endsWith(".") ||
    branchName.includes("..") ||
    branchName.includes("@{") ||
    /[\s\u0000-\u001f\u007f~^:?*[\\]/.test(branchName) ||
    hasInvalidComponent
  ) {
    return m(msg("Enter a valid Git branch name."));
  }
  return null;
}

export const WORKTREE_SUBMODULES_LABELS: Record<WorktreeSubmodules, string> = {
  recursive: msg("Recursive"),
  "top-level": msg("Top level only"),
  none: msg("Skip"),
};

export function resolveCurrentWorkspaceLabel(
  activeWorktreePath: string | null,
  resolve: MessageResolver = m,
): string {
  return activeWorktreePath
    ? resolve(msg("Current worktree"))
    : resolveEnvModeLabel("local", resolve);
}

export function resolveLockedWorkspaceLabel(
  activeWorktreePath: string | null,
  effectiveEnvMode: EnvMode,
  resolve: MessageResolver = m,
): string {
  if (activeWorktreePath)
    return activeWorktreePath.split(/[\\/]/).findLast(Boolean) ?? resolve(msg("Worktree"));
  return effectiveEnvMode === "worktree"
    ? resolve(msg("New worktree"))
    : resolve(msg("Local checkout"));
}

export interface PreviousWorktreeSeed {
  branch: string | null;
  worktreePath: string;
}

export function resolvePreviousWorktreeSeed(input: {
  threads: ReadonlyArray<{
    branch: string | null;
    worktreePath: string | null;
    updatedAt: string;
    archivedAt?: string | null;
  }>;
  currentWorktreePath: string | null;
}): PreviousWorktreeSeed | null {
  let latest: { branch: string | null; worktreePath: string; updatedAt: number } | null = null;
  for (const thread of input.threads) {
    if (
      !thread.worktreePath ||
      thread.worktreePath === input.currentWorktreePath ||
      (thread.archivedAt ?? null) !== null
    ) {
      continue;
    }
    const updatedAt = toSortableTimestamp(thread.updatedAt);
    if (updatedAt === null) {
      continue;
    }
    if (latest === null || updatedAt > latest.updatedAt) {
      latest = {
        branch: thread.branch,
        worktreePath: thread.worktreePath,
        updatedAt,
      };
    }
  }
  return latest === null ? null : { branch: latest.branch, worktreePath: latest.worktreePath };
}

export function resolvePreviousWorktreeLabel(
  seed: PreviousWorktreeSeed,
  resolve: MessageResolver = m,
): string {
  return seed.branch
    ? resolve(msg`Previous worktree (${{ branch: seed.branch }})`)
    : resolve(msg("Previous worktree"));
}

export function resolveEffectiveEnvMode(input: {
  activeWorktreePath: string | null;
  hasServerThread: boolean;
  draftThreadEnvMode: EnvMode | undefined;
  preparingWorktree?: boolean;
}): EnvMode {
  const { activeWorktreePath, hasServerThread, draftThreadEnvMode, preparingWorktree } = input;
  if (!hasServerThread) {
    if (draftThreadEnvMode === "worktree-reuse" && activeWorktreePath) {
      return "worktree-reuse";
    }
    if (activeWorktreePath) {
      return "local";
    }
    return draftThreadEnvMode && draftThreadEnvMode !== "local" ? draftThreadEnvMode : "local";
  }
  return activeWorktreePath || preparingWorktree ? "worktree" : "local";
}

export function resolveDraftEnvModeAfterBranchChange(input: {
  nextWorktreePath: string | null;
  currentWorktreePath: string | null;
  effectiveEnvMode: EnvMode;
}): EnvMode {
  const { nextWorktreePath, currentWorktreePath, effectiveEnvMode } = input;
  if (nextWorktreePath) {
    return effectiveEnvMode === "worktree-reuse" ? "worktree-reuse" : "worktree";
  }
  if (isNewWorktreeEnvMode(effectiveEnvMode) && !currentWorktreePath) {
    return effectiveEnvMode;
  }
  return "local";
}

/** A remote base, or the default base each machine fills in for itself, resolves on any machine,
 * so it keeps Auto balance. Any other branch exists only on this machine and pins it. */
export function resolveEnvironmentSelectionAfterBranchChange(input: {
  automatic: boolean;
  remoteBase: boolean;
  current: "auto" | "manual" | undefined;
}): "auto" | "manual" {
  const { automatic, remoteBase, current } = input;
  return automatic || remoteBase ? (current ?? "auto") : "manual";
}

export function resolveBranchToolbarValue(input: {
  envMode: EnvMode;
  activeWorktreePath: string | null;
  activeThreadBranch: string | null;
  /** `null` when the checkout has a detached HEAD, `undefined` until its status is known. */
  currentGitBranch: string | null | undefined;
}): string | null {
  const { envMode, activeWorktreePath, activeThreadBranch, currentGitBranch } = input;
  if (isNewWorktreeEnvMode(envMode) && !activeWorktreePath) {
    return activeThreadBranch ?? currentGitBranch ?? null;
  }
  return currentGitBranch === undefined ? activeThreadBranch : currentGitBranch;
}

export interface BranchHold {
  readonly branch: string | null;
  readonly environmentId: EnvironmentId;
  /**
   * Each checkout the thread can show before it catches up, with the branch its status reported
   * before the switch. A move from a worktree to the project root lists both.
   */
  readonly checkouts: ReadonlyArray<{ readonly cwd: string; readonly replaces: string | null }>;
}

/**
 * A finished checkout's branch stays on screen until status reports any change, because the status
 * stream and the RPC reply are not ordered and showing status first would flip back to the old branch.
 */
export function isBranchHoldCurrent(
  hold: BranchHold,
  current: {
    readonly canonicalBranch: string | null;
    readonly environmentId: EnvironmentId;
    readonly cwd: string | null;
  },
): boolean {
  return (
    hold.environmentId === current.environmentId &&
    hold.checkouts.some(
      (checkout) => checkout.cwd === current.cwd && checkout.replaces === current.canonicalBranch,
    )
  );
}

/**
 * The base a New worktree thread gets without the user picking one. Only a listed ref qualifies:
 * during a clone the status names an unborn HEAD that no ref backs.
 */
export function resolveDefaultWorktreeBaseBranch(
  refs: ReadonlyArray<Pick<VcsRef, "name" | "isDefault" | "current">>,
): string | null {
  return (refs.find((ref) => ref.isDefault) ?? refs.find((ref) => ref.current))?.name ?? null;
}

export function resolveBranchTriggerLabel(
  input: {
    activeWorktreePath: string | null;
    effectiveEnvMode: EnvMode;
    resolvedActiveBranch: string | null;
    resolvedActiveBranchIsRemote: boolean | null;
    startFromOrigin: boolean;
  },
  resolve: MessageResolver = m,
): string {
  const {
    activeWorktreePath,
    effectiveEnvMode,
    resolvedActiveBranch,
    resolvedActiveBranchIsRemote,
    startFromOrigin,
  } = input;
  if (!resolvedActiveBranch) {
    return resolve(msg("Select ref"));
  }
  if (isNewWorktreeEnvMode(effectiveEnvMode) && !activeWorktreePath) {
    // Only the server can determine a local branch's configured remote.
    return startFromOrigin && resolvedActiveBranchIsRemote === false
      ? resolve(msg`From ${{ branch: resolvedActiveBranch }} (remote)`)
      : resolve(msg`From ${{ branch: resolvedActiveBranch }}`);
  }
  return resolvedActiveBranch;
}

export function resolveBranchToolbarPrBranch(input: {
  activeThreadBranch: string | null;
  resolvedActiveBranch: string | null;
}): string | null {
  return input.activeThreadBranch === input.resolvedActiveBranch ? input.activeThreadBranch : null;
}

export function resolveLocalCheckoutBranchMismatch(input: {
  effectiveEnvMode: EnvMode;
  activeWorktreePath: string | null;
  activeThreadBranch: string | null;
  currentGitBranch: string | null;
}): { threadBranch: string; currentBranch: string } | null {
  const { effectiveEnvMode, activeWorktreePath, activeThreadBranch, currentGitBranch } = input;
  if (effectiveEnvMode !== "local" || activeWorktreePath !== null) {
    return null;
  }
  if (!activeThreadBranch || !currentGitBranch || activeThreadBranch === currentGitBranch) {
    return null;
  }
  return { threadBranch: activeThreadBranch, currentBranch: currentGitBranch };
}

/**
 * Keeps a picked ref's worktree claim only when a read in that worktree finds it checked out.
 * `freshRead` is `null` when the read failed.
 */
export function resolveConfirmedSelectedRef(
  listedRef: VcsRef,
  freshRead: { readonly refs: ReadonlyArray<VcsRef> } | null,
): VcsRef {
  const checkedOut =
    freshRead?.refs.some((ref) => ref.name === listedRef.name && !ref.isRemote && ref.current) ??
    false;
  return checkedOut ? listedRef : { ...listedRef, worktreePath: null };
}

export function resolveBranchSelectionTarget(input: {
  activeProjectCwd: string;
  activeProjectCheckoutRoot?: string | undefined;
  activeWorktreePath: string | null;
  refName: Pick<VcsRef, "isDefault" | "worktreePath">;
}): {
  checkoutCwd: string;
  nextWorktreePath: string | null;
  reuseExistingWorktree: boolean;
  staysInActiveCheckout: boolean;
} {
  const { activeProjectCwd, activeWorktreePath, refName } = input;

  if (refName.worktreePath) {
    // Until the project's checkout root loads, a checkout containing the project counts as its own.
    const isProjectCheckout =
      input.activeProjectCheckoutRoot === undefined
        ? workspaceRelativeFilePath(activeProjectCwd, refName.worktreePath) !== null
        : workspaceRelativeFilePath(input.activeProjectCheckoutRoot, refName.worktreePath) === ".";
    const nextWorktreePath = isProjectCheckout ? null : refName.worktreePath;
    return {
      checkoutCwd: refName.worktreePath,
      nextWorktreePath,
      reuseExistingWorktree: true,
      // Listed refs can predate a checkout made outside the picker, so only Git can confirm this one.
      staysInActiveCheckout: nextWorktreePath === activeWorktreePath,
    };
  }

  const nextWorktreePath =
    activeWorktreePath !== null && refName.isDefault ? null : activeWorktreePath;

  return {
    checkoutCwd: nextWorktreePath ?? activeProjectCwd,
    nextWorktreePath,
    reuseExistingWorktree: false,
    staysInActiveCheckout: nextWorktreePath === activeWorktreePath,
  };
}

export function isWorktreeChangeBlocked(input: {
  runtime: ThreadStructureRuntime | null;
  currentWorktreePath: string | null;
  nextWorktreePath: string | null;
}): boolean {
  return (
    input.nextWorktreePath !== input.currentWorktreePath &&
    deriveCanInterruptRunningThread(true, input.runtime)
  );
}

export function shouldIncludeBranchPickerItem(input: {
  itemValue: string;
  normalizedQuery: string;
  createBranchItemValue: string | null;
  checkoutPullRequestItemValue: string | null;
}): boolean {
  const { itemValue, normalizedQuery, createBranchItemValue, checkoutPullRequestItemValue } = input;

  if (normalizedQuery.length === 0) {
    return true;
  }

  if (createBranchItemValue && itemValue === createBranchItemValue) {
    return true;
  }

  if (checkoutPullRequestItemValue && itemValue === checkoutPullRequestItemValue) {
    return true;
  }

  if (refSearchMatches(itemValue, normalizedQuery)) {
    return true;
  }

  const sanitizedQuery = sanitizeNewRefName(normalizedQuery);
  return (
    sanitizedQuery.length > 0 &&
    sanitizedQuery !== normalizedQuery &&
    refSearchMatches(itemValue, sanitizedQuery)
  );
}
