# Blackbird

Blackbird is Joel Wohlhauser's personal IDE built on top of [T3 Code](https://github.com/pingdotgg/t3code), available as open source under the MIT license. It keeps T3 Code's architecture and updates while adding a different coding workflow and desktop experience. It is a hobby project with no guaranteed support or release schedule.

Blackbird works with Claude Code, Codex, Grok Build, OpenCode, Google Antigravity, Kiro, Pi, Muse Code, fx, and agents from the ACP registry.

[Install Blackbird](docs/user/install.md) on an Apple Silicon Mac, or [run it from source](docs/user/install.md#run-from-source). The public page is [joelwohlhauser.github.io/blackbird](https://joelwohlhauser.github.io/blackbird/); its source is in `site/`. Blackbird preserves T3 Code's [MIT license](LICENSE), including the T3 Tools Inc. copyright notice.

The repository has two remotes:

- `origin`: the `joelwohlhauser/blackbird` repository
- `upstream`: `pingdotgg/t3code`, which remains the base application

## What is custom in Blackbird?

### Separate installation and T3 Code import

Blackbird can be installed alongside T3 Code. Its desktop app has its own application identity, browser profile, `blackbird://` links, and local data under `~/.blackbird/userdata`. Development uses a separate profile and `blackbird-dev://` links. The terminal command is `blackbird`, with `bb` as a short alias. A fresh install adds both to `~/.local/bin`, and neither replaces `t3`. `blackbird .` or `bb .` opens the current folder as a project in the running app, the same as `blackbird app .`. An explicit `T3CODE_HOME` still overrides the data location.

On the first launch, Blackbird offers **Import conversations from T3 Code** when it finds a local T3 Code profile in `~/.t3/userdata`. The import copies conversations and attachments into the empty Blackbird profile. T3 Code keeps its original data. Projects and existing worktrees keep their folders on disk. Settings, sign-ins, remote connections, scheduled tasks, and checkpoint/rollback history are not imported. Plans and subagent output appear as read-only notes. Imported conversations continue in new agent sessions using their conversation history as context.

### Codex-inspired desktop interface

The visual direction is deliberately close to the Codex desktop app: a quiet,
compact dark interface, a project/chat sidebar, tabbed working surfaces, and
panels that reveal tools without dominating the conversation.

The left sidebar includes:

- one compact header row: the search field, then icon buttons for the project filter, New project, and **New chat**. New chat uses the current project; Shift-click opens the project picker;
- Command+N on the new-chat page opens the project picker. Blackbird does not offer repository initialization; add an existing Git repository to use Git actions;
- upstream T3 Code's Pinned, Active, Working, Snoozed, and Settled sections, with drag-and-drop between and within them (the server saves the order). Quick chats appear there like any other chat;
- the Labs **Boring sidebar** mode, which groups chats into project folders (Quick chats get their own folder), with local and remote copies grouped under the human folder name rather than a GitHub `owner/repo` name;
- customizable sidebar thread rows (Settings → Appearance → Sidebar thread rows) with 1-, 2-, and 3-row presets (2 rows by default) and an **Issue priority** item that shows the highest priority of the chat's linked Linear issues as Linear's priority icon;
- a desktop update indicator with download progress and an explicit restart action;
- persistent open/closed state;
- resizing while docked or while temporarily overlaid;
- edge-hover reveal when the sidebar is hidden, without reflowing the app; and
- optional **Spaces** (Settings → Spaces), such as Work and Personal. Each project, including Quick chats, belongs to one space or to all spaces, and each space can have an icon. In a project shared across all spaces, a chat stays in the space it started in and can move with **Move to space** in its sidebar menu. A two-finger swipe on the sidebar, the space buttons, or Option+Command+Left/Right switches between them and reopens that space's last chat.

Option+Tab immediately opens the next chat in the sidebar; Shift+Option+Tab opens the previous one. Navigation follows the sidebar's displayed order and stops at either end. There is no chat switcher or recent-chat ordering. Command+Shift+N opens the Quick-chat start page.

Control+Tab opens the **tab switcher** for tabs inside the current chat (the pinned chat tab, main-area tabs, and right-panel tabs). It only engages when the chat has two or more tabs. There is no Command-held numbered chat-jump hint overlay (the ⌘1–9 shortcuts still work quietly and appear in the command palette).

**Settings → General → Agent notifications** (desktop only, off by default)
posts a macOS notification whenever an agent stops — finished, failed, or
waiting for approval or input — while Blackbird is not the active window.
Every chat starts silent; the bell in the chat header turns notifications on
for that chat. Each chat's choice is saved locally.
Clicking the notification opens that chat. The
release workflow's code-signing step makes this possible; see Development and deployment.

### Shared project settings and multiple machines

Settings → Projects supports defaults across projects and connected machines, with per-project overrides for models, workspaces, automatic pulls, browser access, and actions. New chats can automatically choose among eligible connected machines using load balancing. Usage limits can be pooled across provider accounts and machines, and `/usage-limits` opens the usage view. The usage view's PRs tab counts the pull requests you and your agents merged today, this week, and this month across every GitHub organization, with organization and repository filters; it searches once per distinct `gh` token found in your projects' checkouts, so per-organization tokens are covered.

Async agent questions accept file attachments and can be dismissed without sending an answer. Dropping files onto a sidebar chat opens it and adds the files to its composer without sending. On mobile, several new-task drafts can coexist, pending messages stay visible while attachments upload, and new chats can start on an existing branch.

Desktop window capture is available in Settings → SnapShots and is off by default. Once enabled, its shortcut attaches the current window to your draft with the app name, window title, and optional app text. Markdown images open as a gallery with previous/next navigation.

### Code and diff presentation

Code rendering follows the VS Code **Dark Modern** look: matching typography,
spacing, syntax colors, editor background, line highlighting, and diff
semantics rather than the original high-contrast renderer. The code font stays
monospace and is independent from the system/SF Pro-style interface font.

Blackbird uses:

- [`@pierre/diffs`](https://diffs.com/) for file and whole-file diff rendering;
- [`@pierre/trees`](https://trees.software/) for file, change, and PR trees.

Changed lines use clear VS Code-like red/green backgrounds, with subtler
character-level highlights and change markers alongside the scrollbar. Large
diffs report complete file counts up front and load their patches
progressively, file by file, so the aggregate Diff view stays responsive.

The Diff view can review a selected local commit as well as working-tree and branch changes.

### Workspace tabs and thread details

The chat area and the **normal right panel** form one tab workspace with two
containers, deliberately limited to exactly those two (no arbitrary docking or
nested layouts). Tabs can show:

- browser tabs and local previews;
- terminals;
- the aggregate Diff view;
- normal files and `filename (Working Tree)` whole-file diffs;
- Linear issues;
- GitHub pull requests;
- the chat's linked pull requests list (from T3 Code's PR linking);
- agent device streams (T3 Code's Device panel for phones and simulators); and
- agent/subagent activity.

The chat itself renders as a **pinned tab** at the head of the chat area's tab
strip, inside the single chat header. It carries the chat title (double-click
renames the chat, replacing the old header title text — the project name is
gone from the header), never scrolls out of view, and cannot be closed or
moved to the panel.

Linear opens in the right panel: click a linked issue below the composer or in the thread details card, click a Linear link in a chat message (Command-click opens it in your browser), or pick Linear on the New Tab page, which opens the chat's latest linked issue. A chat has one Linear tab, so opening another issue replaces its page, and Home goes to the chat's latest linked issue, or to Linear's home page when none is linked. Pull request views, including the chat's own PR, always open in the right panel, as in T3 Code. GitHub browser tabs remain available from New Tab.

Tabs are draggable: reorder them within a container or drag them between the
chat area and the right panel. Dragging toward the chat column's right edge
while the panel is closed reveals a drop zone that opens the panel on drop.
Moving or closing the panel's last tab closes the panel. A dropped tab activates in its
new container, and tab layout persists per chat across restarts.

Tabs opened without a specific container, including browser sessions opened by
agents, place themselves automatically: an open panel receives them; with the
panel closed they open in the chat area unless the window is very wide
(`WIDE_WORKSPACE_MIN_WIDTH`, 2200px — above any MacBook fullscreen), in which
case the panel opens. Both tab bars have a Plus button that opens the full New
Tab page in that container (Browser, Terminal, Files, Diff, Linear, GitHub PR,
and Pull request).
Clicking a subagent in the chat always opens it as a read-only, live transcript tab in the right panel, with an Open chat button for the full conversation.
Side chats (`/side` or `/btw` in the composer, or **Side chat** on the New Tab page) open as a workspace tab with their own composer, placed like other new tabs, beside the chat they started from. They stay out of the sidebar, are listed under Details, and closing one you never used deletes it.
A title-bar button toggles the normal right panel; there is no ⌥⌘B binding or
maximize control.
Control+Tab opens the tab switcher described above. Browser-backed tabs
include navigation, refresh, URL, zoom, capture, and other appropriate
browser controls. Zoom shortcuts (Command+=, Command+-, Command+0) also work while the page itself has focus. The screenshot toast's **Paste in chat** adds the capture to the draft of the chat that owned the tab, without sending it. Right-clicking a link can open it in a new workspace tab,
open it in the default browser, or copy it. Selected text and editable fields
offer the usual copy, cut, paste, and select-all actions.
Command+T opens a **New Tab** page with the available Browser, Terminal,
Files, Diff, Linear, GitHub PR, and Pull request surfaces.

Choosing Browser focuses the address bar immediately. Command+L focuses and selects the address while browsing. Home returns pinned GitHub PR and Linear tabs to their linked page; other browser tabs return to the browser start page.

While a browser tab's page or toolbar has focus on macOS, Command+[ and Command+] go back and forward in that tab, Command+F opens Find in page (Enter and Shift+Enter move between matches, Escape closes it), and Command+Shift+C copies the page URL. Find and Copy URL are also in the browser's More menu. Find isn't available for pages streamed from a remote environment. With focus anywhere else, these shortcuts keep their app meaning.

To save memory, the desktop app keeps browser pages loaded only in the four chats opened most recently, chats whose agent is working, and tabs in picture-in-picture or being recorded. Linear issue tabs are the exception: they load only once shown and unload after five minutes hidden. Other tabs keep their URL and title and load the page again when their chat is opened, so scroll position and unsaved form input are lost while logins stay.

**Thread details** is T3 Code's card for the current chat: environment, worktree mode, branch, PR status and watches, Git actions (commit, push, and create PR), a Changes row that opens the Diff tab, editor and project-script actions, servers, automations, and related chats. It sits beside the conversation when the chat column has room and opens as a popover from the title-bar button otherwise. It starts closed, and whether it is shown is remembered per chat. Command+Shift+B or the title-bar button toggles it. The New Tab page's **Files** card opens the repository file browser. Local HTML files opened in the Files viewer receive live Blackbird theme CSS variables (`@layer t3-theme`), in-app `t3-thread://` navigation, and a permission-gated `window.blackbird.files` bridge (`read`, `write`, `onChange`) confined to the HTML file's folder and revocable from the toolbar.

Useful shortcuts on macOS:

- Command+. toggles Standard/Fast service tier while the composer is focused, on start pages and in chats, for models that offer both tiers.
- Command+Shift+B — toggle thread details
- Control+Tab / Control+Shift+Tab — tab switcher for the current chat's tabs;
  when the chat has no extra tabs, the shortcut does nothing
- Command+T — open the New Tab page
- Command+W closes the active workspace tab. On the chat tab, it settles the
  thread and opens a fresh thread in the same project or Quick chats.

Once a day, at a random daytime moment at least 20 minutes into a session, a **shortcut tip** card in the bottom-right corner teaches one keyboard shortcut. Tips use your own keybindings and the current platform's key symbols, and cycle through every shortcut before repeating one. Dismiss the card with its close button, or turn tips off from the card or in Settings → General → Daily shortcut tips.

### Git worktree workflow

Blackbird incorporates the worktree workflow originally developed in Joel's
Treehouse VS Code extension, without Treehouse's Linear/dev-server features.
The composer can start work in four ways:

1. **Current checkout** — use the main checkout directly.
2. **Existing worktree** — choose an already-created worktree from a searchable
   selector.
3. **New worktree** — create a worktree for an existing local or remote branch
   selected in the `from` control.
4. **New worktree & branch** — create both, with an explicit branch name and a
   selectable base branch instead of assuming `origin/main`.

New worktrees:

- are stored under an environment-specific configurable root, defaulting to
  `~/repositories/.worktrees`;
- use a repository/branch directory layout;
- link `.env` files from the main checkout;
- initialize submodules recursively unless the environment's **Submodules**
  setting or the repository's `t3.json` limits or disables that; and
- run all filesystem and Git operations on the environment that owns the
  project.

Agents can start the same workflow from an active chat with two MCP tools. `create_worktree` creates or reuses a worktree for a branch and returns its path: an existing branch reuses its checkout or gets a new worktree, a remote-only branch is checked out, and an unknown branch creates a new one. `switch_directory` moves the chat to any existing folder, such as that worktree or another repository (Blackbird finds or creates the project for it), which also takes a Quick chat into a repository. The same conversation keeps its history; the current turn ends after the switch, and a new turn always resumes work in the destination, using the agent's `continuationPrompt` when it gives one. `worktree_handoff` does both in one call. Paths and worktree setup run on the owning local or remote environment. New worktrees honor the environment's **Start from origin** setting and project setup script.

**Settings → Workspaces** lists the existing registered worktrees on one
selected environment at a time. Main checkouts are omitted. Each row shows the
worktree's storage use, associated active and archived chat count, Git state,
last chat activity, and the status of a Linear issue inferred from the branch
or worktree folder name. Deleting a row removes only the worktree and makes the
row disappear; it never archives or detaches chats. Issue status is read through
the environment's own Linear connection.

### Composer and agent controls

Images, videos, voice notes, pasted text, and file-only messages keep distinct attachment cards in the conversation. When a provider reaches its usage limit, configured load balancing can choose an available provider. Stop completes even when the provider does not cooperate, with force stop available for a stuck agent.

### Agent swarms and native board

Blackbird can turn a new chat into an orchestrated **Agent Swarm** using the composer **Swarm** picker left of the model selector. Each swarm designates that root chat as its **Orchestrator** (the only chat shown in the left sidebar) and coordinates spawned child threads (with sequential short worker IDs `W-1`, `W-2`, … usable across board and thread tools alongside titles and full IDs, 1:1 task-scoped workers with optional existing-worktree or existing-branch attachment, direct `@W-N`/`@TASK-N` peer mentions in public board threads with finished-worker wake protection, per-thread peer wake caps, and delivery notes, and early high-signal mid-run channel alerts for breakthroughs, reusable tools, or blockers) through a built-in SQLite **Board** (a hidden read-only **BOARD → Dashboard** default view rendered inside a strict CSP sandboxed iframe that adapts to light and dark themes and shows relative last-updated time plus generation duration, a living high-level **Brief** seeded from the opening prompt and editable in **BOARD → Brief** or via `update_brief`, single-row `TASK-N` tasks defaulting to **In progress** with Linear-style priority icons, per-state segmented tabs, keyboard navigation, animated on-demand or full-screen details, `blockedBy` dependency DAG flow, optional `softTimeoutMinutes` timeboxes, atomic lease claims, and comments, FIFO exclusive resource locks surfaced in Tasks, **BOARD → Agents** listing spawned agents newest first in compact two-row cards with status filter tabs defaulting to **Running**, a built-in read-only **BOARD → Advisor** periodic retrospective agent that runs on a configurable slow cadence with fresh context on the Orchestrator's model and reasoning level, defaults to silence when healthy, posts concrete high-leverage advice to `#advisor` for the Orchestrator to respond to in-thread without waking the Advisor, and logs every silent or posted run with transcript links, `#general`, permanent `#advisor`, and described custom channels with Slack-style 1-level threads, scoped thread wakeups, explicit mention steering, busy coalescing, and Markdown rendering for agent-authored content) rendered in a pinned, non-closable **Swarm** workspace tab with persisted per-swarm UI state, a responsive collapsible rail ordered `BOARD`, `RESOURCES` (live + multi-day Quota and Compute history charts with preset and custom time ranges), and `CHANNELS`, plus status, lifecycle, and `Reset context` (`reset_session`) controls with explanatory tooltips in the rail footer. By default, only the selected orchestrator provider starts enabled. The composer **Swarm** popover also surfaces any other active swarms running on the same environment alongside 3-tier **Model Policy** (`Primary` / `Rare` / `Specialized`) allowlists, a shared policy note, the burn stop threshold, a fast-mode server ban, and reset-countdown diversity hints configured under **Settings → Swarms**; live host RAM caps, Linux systemd cgroup slice enforcement (or strict host CPU gating when cgroup slices are inactive, plus quiet blocked heartbeats and separate Codex sessions for configured swarm agents), 5-minute `[Swarm Wrap-Up]` grace windows before interrupting draining, soft-timeboxed, or `<99%` hard-capped workers with weekly quota-reset wakes and per-provider auto-resume, bounded/paginated board reads (`limit`/`since`/`full`/`parentMessageId`), event-driven Orchestrator heartbeats, and lazy `worktree_handoff` sync with automatic cleanup of clean merged worktrees on task completion (plus dirty worktree confirmation on hard delete) are managed per environment without separate swarm projects or external services.

New swarms start with project instructions and the Blackbird tools each role needs. Use **Swarm → Context** in the composer or the running swarm to add standing instructions, personal or team instructions, enabled skills and external MCP servers. The Orchestrator, Workers and Advisor can inherit or override the shared settings. Role instructions add to the shared text. The Advisor and Dashboard receive no extra skills or servers. The Advisor can post advice, but cannot change the swarm's settings or work. The Orchestrator owns the Living Brief. Only you can edit standing instructions.

Existing swarms keep their previous setup until you save Context. Changes apply on the next turn after background work ends. Previous messages stay in the conversation. Context controls what Blackbird supplies. It does not limit filesystem access or replace provider permissions. Codex and Claude Code support native instruction and skill filtering. Cursor reads the selected home and workspace `AGENTS.md` files directly. Its `.cursor/rules` and hooks stay off because Cursor bundles them with MCP settings. Other providers may still discover their own rules, skills or integrations.

In **Swarm → Quota**, drag the weekly soft and hard limits or enter percentages, then save all providers together. Usage stays live while editing. One save sends the running orchestrator a single update. Click a blurred subscription email to reveal it.

Use **Burn** to prioritize capacity before a weekly reset or an expiring reset credit. For Codex and Claude subscriptions on CLIProxyAPI, Blackbird sets a missing routing prefix on first save and verifies that the route belongs to one subscription. New Swarm turns on that provider use only the selected subscription. If the route cannot be verified or the five-hour window fills, targeted work waits. **Burn all subscriptions** keeps automatic routing. Burn suspends the usual weekly caps until the stop threshold (99% by default in **Settings → Swarms**) or a weekly reset, including a manual reset. Choose **Use saved limits** or **Disable provider** for what happens next. Stopping Burn yourself restores the saved limits. Reset credits stay manual.

### Quick chats

Quick chats are for questions and small tasks that do not belong to a project,
repository, or specific folder. They run from the user's home directory, use
the headline **"How can I help you?"**, and omit project Git actions.

Quick chats are Blackbird's version of T3 Code's "start without a project". A
new project draft offers **or start a quick chat** under its heading, the
command palette's **New thread in...** lists **Quick chat**, and a Quick chat
draft can be moved into a project from the picker under its heading.

The orchestration layer still requires a project, so the server creates a
reserved internal `blackbird-quick-chats` project on demand
(`projects.ensureScratch`) on the primary environment. The sidebar lists its
chats like any project's, and new-chat project pickers leave it out. The legacy
`blackboard-quick-chats` id is recognized only for migration.

### Thread deletion

Deleting a thread is a hard delete. After the deletion's cleanup effects finish, `ThreadPurge` removes every row of the thread and its subagent threads, their attachments, provider event logs, checkpoint refs, matching server trace lines, and the provider's own transcript (Claude, Codex, and Grok, including imported terminal sessions). SQLite runs with `secure_delete`, so removed rows are zeroed. Clients drop their cached copy and per-thread state, and reconcile cached threads against the server after reconnecting. A failed cleanup effect or a live provider session postpones the purge to the next storage sweep.

Deletion of a delegated child on a linked environment waits through temporary outages. If the link expires, is revoked, is replaced, or no longer permits controlling the child, local deletion still finishes; delete the remote child chat on its owning environment.

### Read aloud

Assistant messages can be read aloud with Google Gemini (`gemini-3.1-flash-tts-preview`) directly through **Settings → Voice → Read aloud**, alongside upstream's system, local, Grok TTS, OpenRouter, and ElevenLabs speech providers. Save a Gemini API key (or secret reference) on the selected environment, pick a Gemini voice (`Alnilam` by default) and speed, and use the play button beside Copy or the bottom playback bar to stream audio across desktop, web, and mobile.

### Agent browser

Agents drive the same browser tabs you see with upstream T3 Code's `preview_*` MCP tools: `preview_status` first, then `preview_open`, `preview_snapshot`, `preview_act` and the rest. `preview_open` takes a browser profile, so an agent can open a tab signed in with a saved profile, for example a test account.

- Tabs an agent opens start at the MacBook Air 13″ size (1470 × 956).
- Agent typing and pasting go to the page as native input, and focus returns to what you were typing in after an agent click.
- Chats on the MacBook drive the tab shown in the desktop app, also when the chat is in the background. Remote chats use a headless Chrome on the remote environment that is streamed into the app, so its `localhost` works but your Mac's logins do not.
- While you hold control of a tab, the agent's actions fail until you release it.

### Shared skills and instructions

**Settings → Skills** makes Blackbird the source of agent skills on each environment. It links Blackbird's bundled autopilot skills (switchable off together with their injected instructions), the skill that ships with Playwright CLI, and the skills of configured folders or git checkouts into `~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills` and `~/.gemini/config/skills`, keeping git sources pulled or synced both ways every minute. A source's `AGENTS.md` can be added to every agent session or linked as the global instructions. See [Shared skills and instructions](./docs/user/composer.md#shared-skills-and-instructions).

### Keep awake

**Settings → Keep awake** has two levels, both driven by whether agents on the server are working. **Keep awake while agents work** (upstream's server setting, on by default) keeps the computer from idle-sleeping while any run is active and for a minute after the last one ends. A standalone server (CLI, remote Linux, Windows) holds its own inhibitor (`caffeinate`, `systemd-inhibit`, or PowerShell). When the macOS desktop app hosts the server, the server only reports the working state to the app, which holds an Electron power-save blocker instead, so the battery and heat limits below apply. Closing the lid still sleeps the Mac at this level. **Keep awake with the lid closed** is the full level: after a one-time setup it also keeps the MacBook awake with the lid closed while agents work. Chats on remote environments don't count. A coffee cup in the sidebar footer opens these settings; it is dimmed unless the Mac is being kept awake, and its tooltip says why. The ideas come from [Insomnia](https://github.com/krishhgg/Insomnia).

- **Always** keeps the Mac awake with the lid closed even when no chat is working, so it stays reachable. It works even with Keep awake while agents work turned off. Battery, heat, and hotspot rules still apply.
- **Set up…** asks once for the administrator password. It installs a sudoers rule (`/etc/sudoers.d/blackbird-awake`) that allows only `pmset -a disablesleep 0/1` and `pmset -a lowpowermode 0/1` without a password, plus a LaunchAgent that runs every 15 seconds. **Remove** takes both away.
- When the lid closes, the display is put to sleep. The sleep switch keeps macOS from doing that itself.
- On battery, the Mac is allowed to sleep below 10% and at critical heat, at both levels. With the lid-closed setup, Low Power Mode also turns on below 40% and when the Mac gets seriously hot. The thresholds and heat rules are configurable.
- With **Hotspot failover** on, Blackbird turns on Personal Hotspot on a nearby iPhone signed in to the same Apple Account and joins it when the internet drops while the lid-closed setup keeps the Mac awake, retrying with backoff. It removes the hotspot from macOS's known networks so macOS doesn't prefer it, scans every 30 seconds, and turns Wi-Fi off and on to let macOS rejoin a known network as soon as one appears that wasn't in range when the internet dropped. A network that was in range then is retried every 10 minutes, in case it is still down. Neither switch sends a notification. A small helper app (`native/hotspot/`, Blackbird Hotspot) uses the same private Instant Hotspot API as the Wi-Fi menu and asks once for Location Services, which macOS requires for Wi-Fi names, so a macOS update can break it.
- Blackbird only undoes what it changed. If sleep was already disabled or Low Power Mode was already on, it stays that way afterwards. If the battery can't be read, the Mac is allowed to sleep.
- Every change is written to `awake-journal.json` in the state directory before it is made. Quitting Blackbird undoes it. If Blackbird crashes or hangs, the LaunchAgent turns sleep and Low Power Mode back on within about a minute. The next launch also cleans up, and a restore that fails is retried rather than forgotten.

### Missed automations

**Catch up missed automations**, next to Scheduled tasks in Settings, is off by default. It is set per environment, with an on/off override per project. When it is on, a fixed-time task that was missed while the Mac slept or Blackbird was closed runs once when the app wakes, then returns to its normal schedule. Missed days aren't replayed one by one, and time a task spent paused doesn't count as missed. The task row says what happened, for example "Caught up at 10:27 AM · 11 missed runs since Thu, Oct 15". When it is off, a fixed-time run more than 10 minutes late is skipped.

Scheduled tasks don't start while the machine is offline, because their runs would only fail. A due task waits until a request to `api.anthropic.com` gets an answer, checked every 5 seconds, and then starts. Time spent waiting counts as late for fixed-time tasks. Run now and webhook deliveries start without this check. When a scheduled task bound to a thread fails to start, Blackbird posts an error notice at the bottom of that thread and returns it to Active, and Settings shows a count of enabled tasks whose last run failed.

### Linear, GitHub, and links

The normal right panel has browser-backed integration tabs:

- **Linear** uses T3 Code's issue tracker integration: each environment connects Linear with a personal API key under Settings → Source control & issues. Blackbird has no Linear client of its own.
- A chat can link several Linear issues, stored as T3 Code issue links. A branch named after an issue, such as `eng-123-add-login`, links it when the chat starts on that branch or moves to it. Link more with **Link issue** in the thread details card, and agents link one with the `link_issue` tool and the issue's URL. Linked issues show with their live status below the composer and in the thread details card, and open in the Linear tab; unlink one there and it stays unlinked. Linear issues work in every project of a connected environment; binding a project to a team in Settings only adds that team to the Issues page and allows writes there.
- The branch link is first recorded as a `linear:<ID>` thread tag, as were older chats' links. The environment's server turns tags into issue links as soon as Linear can be read: for that chat right away, and for every chat at startup and after a Linear key is saved. A tag whose issue can't be read yet stays and is tried again later.
- **PR** uses the authenticated GitHub CLI (`gh`) to detect the pull request for
  the current branch and open the GitHub page inside Blackbird.
- **Previews** pills in a pull request's Summary tab list the preview
  deployment links found in the PR's comments. Click opens one in an in-app
  browser tab; right-click copies it. The matched hosts are configurable in
  Settings → Diffs & pull requests and default to `*.vercel.app`; Vercel branch previews are
  labelled by project. The chat header's **Preview** button opens the same
  previews for the chat's open linked PRs: one opens directly, several open a
  menu grouped by PR.

PR chips, composer PR actions, and **View PR** open the internal PR tab rather
than the system browser. Links opened by a page in the in-app browser navigate
that same tab, including links to a different domain. Other chat/terminal links
can ask each time, always open in the normal right panel, or always open in the
default browser; this is configurable in Settings → Browser.

New drafts in a Git project show a Linear issue picker in the composer when the project's environment has a Linear key. Its **Assigned to me**, **Triage**, and **All issues** views search titles and descriptions as you type across every team of the workspace and load more issues as you scroll, with priority and status icons. A team filter (defaulting to the team the project is bound to), status and priority filters, and a priority sort are saved per project. Picking an issue uses its Linear branch name: a branch already checked out in a worktree selects **Existing worktree**, one checked out in the main checkout selects **Current checkout**, a local or remote branch without a worktree selects **New worktree** for it, and otherwise **New worktree & branch** is prefilled with the branch name and starts from the default branch. Nothing is created until you send. **Unlink** returns the draft to the current checkout. **Create issue** opens Linear's own new-issue page in a Linear tab and picks up the issue you create there.

## Local and remote environments

Environment settings are host-specific. Remote worktrees default to `~/repositories/.worktrees`; `~`, `.env` links, and setup scripts resolve on the machine that owns the repository. Environment labels are user-chosen and can differ from the SSH hostname. Rename a saved environment from its row in Settings → Environments; the name is saved on that device and the server's name does not replace it.

The desktop app bundles a matching remote server. Desktop and mobile share an existing remote service through its Remote link. Keep desktop and remote versions aligned rather than starting a separate upstream backend against the same database.

Agents can request a link to another environment, subject to the destination's access approval. Linked environments use the same scoped tool permissions as other remote connections. Thread details also lists development servers started by the thread so they can be inspected or stopped.

## Development and deployment

Use the Node and pnpm versions pinned in `package.json` (currently Node 26.12.1 and pnpm 12.14.0). Install dependencies and start development:

This installs the `t3` command. Run `t3` to start the server and open the web app.

```bash
pnpm install
pnpm dev
```

The web client is suitable for everyday UI development and browser testing. See [Development](docs/operations/00_development.md) for setup, isolated data, and desktop builds. Use focused tests and typechecks for the code being changed; `AGENTS.md` contains the repository's detailed safety and verification rules.

Every push to `main` runs the **Blackbird release** GitHub Actions workflow. It builds macOS Apple Silicon installers and self-contained server archives (`linux-x64`, `linux-arm64`, and `darwin-arm64`), signs the macOS app with the same persistent certificate, verifies the extracted app and server archives, and publishes the DMG, update ZIP, server archives, unified checksums, and update metadata as one GitHub release. Versions are `0.3.<workflow run number>`. The workflow can also be started manually from GitHub's Actions tab. Failed builds never replace the latest release.

Install the DMG from [GitHub Releases](https://github.com/joelwohlhauser/blackbird/releases) once. Subsequent versions appear in the left sidebar. Download the update there, then choose **Restart to update** when ready. Blackbird does not restart automatically. Existing locally deployed installations need this one-time installation to gain the release feed and persistent signing identity.

These builds use a self-signed certificate and are not notarized by Apple. macOS may require approval in **System Settings > Privacy & Security** on first installation. It may also ask for Keychain access after an update. Release downloads are public, and Blackbird checks GitHub for updates automatically.

Signing setup and recovery are documented in [Desktop releases](docs/operations/blackbird-releases.md). The personal deployment script has been removed. Remote hosts supervised by `blackbird-managed.service` self-update from the attached GitHub Release server archives via the sidebar Update action or `t3 update`; legacy manual `blackbird.service` setups require a one-time migration preserving `T3CODE_HOME` and `service.env` (see [Updating Blackbird](docs/user/updating.md#remote-environments)). Keep remote versions in mind when testing new desktop features against an older server.

## Git workflow

Blackbird is a one-person hobby project. Normal changes go directly to `main`:

```bash
git add -A
git commit -m "type(scope): concise description"
git push origin main
```

Do not create a feature branch or pull request unless Joel explicitly asks for one. Every push to `main` runs the Blackbird release workflow; inherited upstream workflows stay disabled.

## Updating from T3 Code

T3 Code should always remain the foundation. To integrate the latest upstream
changes:

```bash
git fetch upstream
git merge upstream/main
git push origin main
```

Commit any local Blackbird work before starting the merge. Resolve conflicts by
preserving the upstream feature and Blackbird's custom invariants, especially
around the left sidebar, Quick chats, composer/worktrees, file and diff
rendering, the two right-side surfaces, browser integrations, settings,
persistence, and branding. Avoid rebasing or flattening away upstream history;
the merge relationship is useful for the next update.

## Documentation

Start with [Blackbird's installation and update guides](./docs). The remaining upstream guides explain shared features and internals; some still use T3 Code names or describe upstream services. The feature map above describes Blackbird's custom behavior.

- [Keyboard shortcuts](./docs/user/keybindings.md)
- [Project settings](./docs/user/project-settings.md)
- [Appearance preferences](./docs/user/appearance.md)
- [Remote access](./docs/user/remote-access.md)
- [Connect Claude Code, Codex, ChatGPT and other agents over MCP](./docs/user/outside-agents.md)
- [Updating Blackbird](./docs/user/updating.md)
- [Source control integrations](./docs/user/source-control.md)
- [Internal architecture overview](./docs/internals/01_architecture.md)
- Multiple accounts: [Codex](./docs/user/providers-codex.md) · [Claude](./docs/user/providers-claude.md)

[All docs](./docs/README.md) has the full list.
