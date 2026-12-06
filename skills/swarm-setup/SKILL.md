---
name: swarm-setup
description: Prepare a workspace, verification loop, credentials, docs, and kickoff prompt before launching a Blackbird agent swarm. Use when the user wants to set up a new swarm, lab, competition, security audit, or greenfield project for agents to run autonomously.
---

# Swarm setup

Prepare everything a Blackbird swarm needs so the user can open a Swarm thread in the project and start with a short prompt. Do not start the swarm or build the final solution during setup.

## 1. Pick the host and folder

Check the user's instructions for a default swarm host or folder layout; otherwise use the current machine and ask if the path is unclear. Create a dedicated folder for the swarm, and register it in Blackbird with `project_create` (with that host's `environmentId` when remote) so the user can start the swarm straight inside it.

## 2. Clarify only what is open

If the goal, scope, or guardrails are open-ended (typical for a new app), ask a few short questions first (`html_render` works well when there are several choices). If the target is already fixed (a competition, a repo to audit), skip the interview and start setting up.

## 3. Build and verify the workspace

Give the swarm ground truth and a fast feedback loop:

- **Layout:** Clone or download inputs, create `notes/` (Blackbird's swarm prompt tells workers to record verified findings and dead ends there), and add whatever working or output folders fit.
- **Verification loop:** Install runtimes, local verifiers, test environments, or reference tools so agents can check their own work. Run a real smoke test to prove they work before finishing.
- **Credentials and access:** Use `request_secret` when a token or password is needed. Store secrets in `chmod 600` files outside git (or gitignored) and never print them. For interactive logins on a remote host, give an SSH port-forward command or clear minimal steps.

## 4. Write short docs for the swarm

- `AGENTS.md` with `CLAUDE.md` symlinked to it (`ln -s AGENTS.md CLAUDE.md`): keep it tiny. One line for the goal, one line per folder, and a pointer to `README.md` if there is one. No plans, no worker roles, no next steps.
- `README.md` (only when needed): factual reference for swarm agents. Cover how to verify, run, or submit, the host's resource limits (CPU, RAM, container runtime), external rate limits or deadlines, and hard guardrails (embargoed findings, allowed test recipients, no unapproved external actions).

## 5. Hand off a kickoff prompt

Name the project to open as a Swarm thread, and output a short, high-level markdown kickoff prompt in a code block. Include the goal, guardrails, decision rights (what the swarm decides on its own, what needs human approval, and what safe prep continues while waiting, such as packaging artifacts locally), what is already set up (paths, credentials, running services), and when to stop. Keep it high level: no architecture spec and no worker split.
