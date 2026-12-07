# Agent runtimes, persistent scopes, and workspaces

CarapaBoard coordinates several kinds of LLM work. Three independent choices
determine what an invocation knows and can do:

1. **Runtime** — DirectLLM or a CLI agent.
2. **Persistent scope** — a group folder or an objective folder.
3. **Execution workspace** — the repository mounted by CarapaBox.

Do not infer one choice from another. A project can have a repository and still
use DirectLLM. An objective folder can hold the durable context for a run while
the owning project's repository remains available through sandbox-backed
tools. Runtime selection controls how the model is invoked; it does not change
which project or objective owns the conversation and memory.

## The three axes

```text
Persistent scope                    Runtime                         Execution workspace

groups/<project>/              ┌── DirectLLM in CarapaBoard ───┐
  transcripts, rules, memory ──┤                               ├── read-only fs tools ──┐
  objectives/<objective>/      └── CLI via run-agent.sh ───────┘                        │
       state, reports, rules                    │                                       ▼
                                                └──────────────▶ CarapaBox sandbox ──▶ mounted repo
                                                                     CLI CWD
```

- The **persistent scope** supplies identity, transcripts, rules, memories,
  objective state, and artifacts.
- The **runtime** determines whether CarapaBoard calls an HTTP-compatible model
  directly or launches a CLI harness through `run-agent.sh`.
- The **execution workspace** is the project repository as mounted inside the
  effective CarapaBox sandbox. It supplies code and the hard filesystem
  security boundary.

DirectLLM has no process CWD. CarapaBoard assembles its system context from the
group and, when applicable, objective scope. If it calls `ripgrep`,
`read_file`, or `peek_files`, CarapaBoard dispatches that operation to the
project’s effective sandbox and restricts it to the configured workspace
roots. The model receives the tool result; the DirectLLM client itself does not
move into the sandbox.

A DirectLLM chat run makes at most 100 tool rounds (20 for memory reflection,
which fails at its limit). When a chat run reaches the limit, CarapaBoard sends
one more request with `tool_choice: 'none'` asking for a plain-text account of
what was found and what is missing; any tool calls it returns are not executed.
If that request returns no text or fails, the run ends with a visible
"Stopped after N tool rounds…" notice that quotes the start of the last tool
result.

A tool call repeated with the exact same arguments and the exact same result
is not executed a fourth time in a row: the model instead receives a
"Not executed" tool output, and if it asks for the same call again the run ends
with the same no-tools final answer as at the turn limit. Memory-reflection
runs are excluded from this guard.

## Chat mode versus Work mode (Kanban)

Chat and Work are two CarapaBoard execution surfaces. They do not name a model
runtime: Chat can use either DirectLLM or a CLI harness, while every executable
Kanban stage uses a CLI harness in a CarapaBox sandbox.

### Chat mode

An interactive conversation enters through `src/agent-runner.ts`:

1. CarapaBoard resolves the conversation's configured agent binding.
2. A DirectLLM binding is called by the CarapaBoard process. No CLI process is
   spawned and there is no CLI CWD.
3. A CLI binding calls `runContainerAgent()`. The sandbox runner writes
   `args.json` and `prompt.txt` beneath the run's IPC directory, then asks
   CarapaBox to execute `run-agent.sh <run-directory>` inside the effective
   sandbox. `run-agent.sh` starts the selected harness (`claude`, `codex`,
   `pi`, and so on).

   When the user's own chat message (after removing `[CONTEXT_SUMMARY:…]` and
   the group trigger) starts with a slash command such as `/goal tests pass`,
   the runner also writes that trimmed raw text to an optional
   `user-command.txt` beside `prompt.txt`. `prompt.txt` is unchanged. No file
   is written for task or stage runs, scheduled or objective runs, DirectLLM
   runs, commands the Board intercepts itself (DirectLLM `/reflect`), or messages that
   do not start with a command. The file only exposes the command: the
   CarapaBox runtime decides which commands, if any, it forwards to the
   harness as a real slash command, and a runtime that does not know the file
   ignores it.

The CLI chat CWD is resolved per conversation:

- Without a chat worktree, it is the effective container workspace root.
- With `use_worktree`, it is `.worktrees/<selected-branch>` or the generated
  `.worktrees/chat-<conversation-id>` beneath that workspace. When the
  project has no explicit Workspace Path (and the sandbox is neither shared nor
  inherited), the worktree path follows the stack service's working directory
  instead of the conventional `/workspace/<folder>` root, which need not exist
  in custom stacks. The conversation Browser uses the same worktree.
- An explicit `work_dir`, used by scoped callers such as objective work, is
  resolved beneath the effective workspace for standalone sandboxes and
  beneath the inherited workspace root for shared sandboxes.

Chat sessions are conversation-scoped. Eligible Claude and Codex chat bindings
may keep a warm harness process, but every cold start still follows the same
`run-agent.sh` path.

Compaction (`/compact` or auto-compaction at 80% context) starts a fresh
provider session: the number of `compaction_marker` entries in the conversation
transcript is part of the warm process key, so the next turn gets a new session
directory and no `--resume`. The compaction summary is handed over as a
`[CONTEXT_SUMMARY: …]` block. The previous warm process idles out on its own.
A failed or stopped compaction keeps the current session and writes no summary.

Text after `/compact` (`/compact` alone or followed by whitespace; `/compaction`
is an ordinary message) is sent as the next user message of the conversation
once the compaction has finished, so it runs in that fresh session. If the
compaction fails, produces no summary or is stopped, nothing is sent and the text
stays in the stored `/compact …` message. The composer's `/` autocomplete lists
`/compact` with the other commands (a board-native entry of type `command`; it
wins over a same-named skill or sandbox command).

### Work mode (Kanban)

Moving or executing a card in an executable stage enters through
`src/modules/kanban/task-executor.ts` and the task pipeline:

1. The stage resolves its worker harness, model, prompt, and sandbox settings.
2. The pipeline calls `runContainerAgent()` with the task and stage identity.
3. The sandbox runner creates or reuses the task worktree when the project's
   `taskCheckoutMode` is `worktree`.
4. As in CLI chat, it writes a run-specific IPC payload and asks CarapaBox to
   execute `run-agent.sh <run-directory>` inside the sandbox.

The Kanban CLI CWD is the task's `.worktrees/<task-branch>` when branch-per-task
execution is enabled; otherwise it is the effective workspace root/shared
checkout. Each executable stage is a separately tracked agent invocation.
Active/coding stages may use an eligible warm process. Testing and Review use
fresh isolated processes, except for a same-stage format-repair continuation.

The group folder remains separately mounted as project context (normally
`/workspace/group`); it is not automatically the CLI CWD when a repository or
worktree is selected. Agent processes live in the sandbox and are independent
of the CarapaBoard and CarapaBox service processes after launch.

| Surface           | Entry point                                              | CLI spawned? | Normal execution location                                                |
| ----------------- | -------------------------------------------------------- | ------------ | ------------------------------------------------------------------------ |
| Chat + DirectLLM  | `src/agent-runner.ts`                                    | No           | CarapaBoard process; repository access only through sandbox-backed tools |
| Chat + CLI        | `src/agent-runner.ts` → sandbox runner → `run-agent.sh`  | Yes          | Effective workspace root or conversation worktree                        |
| Work/Kanban stage | task executor/pipeline → sandbox runner → `run-agent.sh` | Yes          | Effective workspace root or task worktree                                |

### Task worktree binding across restarts

In `worktree` checkout mode a task owns the branch `branch_name` and its
`.worktrees/<branch>` folder. The startup sweep (`sweepOrphanedWorktrees()`)
clears the stored `worktree_path` only for tasks that are not running and sit in
a done-type stage. Cards in executable stages (pending re-execution), cards
parked in queue stages (Question, Backlog, Failed) and A/B experiment variants
keep their binding, because their branch is unmerged and the folder is retained
on purpose.

The Changes tab's default-branch integration (status, update from the default
branch) needs only the task branch and its `.worktrees/<branch>` folder, not
`worktree_path`. If the folder is missing, it reports "Task worktree is
missing…"; a task without a branch reports "The task has no branch."

The Changes tab also lists nested repositories reported by the project's
`.agent/worktree-inspect.sh` hook (files and patch, grouped under the
repository name), for task cards and for worktree chats. Chats on the main
checkout show them too: the board runs the same hook with the repository root
as the working directory, and the list holds each nested repository with at
least one commit, also when it is clean and fully pushed (uncommitted changes
or commits that are not pushed are counted, not listed).
These entries are listed below the staged and unstaged sections, apart from the
project's own files. A hook that only knows task worktrees must print an empty
list there. Without the hook, or if it fails, only the project's own branch is
shown. Chats on the main checkout can stage, unstage, discard and commit nested
repository changes right there — each nested repository renders the same
controls as the project's own block, and its file rows are relative to its
root. Worktree chats render the same controls per nested repository as for the
project's own block (Stage, Unstage, Discard per file, Stage all, Discard all,
Commit — each acting only inside that repository's clone), plus a Discard
button in the repository's toolbar that resets the clone to the base commit
the hook reports while the worktree and the other repositories stay; task
cards still show the entries read-only.

Every nested repository block of a main-checkout chat also shows the same
default-branch sync row as the project (ahead/behind counts after a Fetch, and
Fetch, Pull and Push buttons). The board never takes a nested repository's
remote from its `.git/config` — that file is writable by sandbox agents, and
the host's SSH keys must not be sent wherever an agent points them. Instead the
hook reports the remote URL it finds (`remote_url`), the owner confirms that URL
once in a dialog on the first Fetch, Pull or Push, and the board stores the
confirmed URL in the project settings (`confirmedNestedRepositoryRemotes`) and
uses only that stored URL from then on. If the configured remote later changes,
the row warns and offers to confirm the new URL; until then the buttons keep
using the stored one. A nested repository without any remote has its buttons
disabled. Pull keeps the project's rules inside the nested repository
(fast-forward only, no uncommitted changes, same shared-checkout lease).

Every sync row — the project's own and each nested repository's — also knows
the repository's other remotes, read keyless from the local config
(`git config --get-regexp '^remote\..*\.url$'`). One remote is the primary:
the project's stored `repositoryUrl`, or for a nested repository the confirmed
remote above. Every other remote is extra, and an extra remote's URL is used
only after a signed-in user confirmed it once
(`POST /api/projects/:pid/git/confirm-remote` with `repository` and `remote`;
the project's own extra remotes are confirmed with `repository: "."`, and only
SSH URLs are accepted). Push sends the captured snapshot commit to the primary
first, then to each confirmed extra remote in name order — one git call per
remote, each pinned to that remote's confirmed URL, all under one lock with one
snapshot, and a failure on one remote does not stop the others (unconfirmed
extras are skipped and reported as needing confirmation). Fetch fetches the
default branch from the primary and from every confirmed extra remote. The
ahead/behind counts and Pull always use the primary remote only (fast-forward,
as before); an extra remote's counts come from its own tracking ref
(`refs/board/remotes/<remote>/<branch>`), with no network access. The row's
remotes indicator lists each remote with its state — confirmed with its counts,
or needing confirmation — and clicking an unconfirmed one opens the
confirmation dialog for that remote.

A project can also set a release branch (Project settings → Repository →
Release Branch, next to Default Branch; it must be a valid branch name and
differ from the effective default branch). The release branch applies to the
project and to every nested repository that has both branches locally: when
`releaseBranch` is set and the repository has `refs/heads/<releaseBranch>`,
its block shows a second sync row for that branch, with the same counts, Fetch
and Push (to every confirmed remote) as the default-branch row. Pull follows
the existing rules, so it stays disabled with the existing reason while that
branch is not checked out. The four sync routes accept an optional `branch`
parameter, which must be the configured default branch or the release
branch (anything else is a 400 before any git command runs). Unset, the tab
behaves exactly as without the setting.

When both configured branches (the default and the release branch) exist
locally in the repository, the block also shows a "Promote \<source\> →
\<target\>" button that opens a preview dialog (`GET …/git/promote-preview`,
no network: the commits of `target..source` up to 50 plus their total, the
remotes that will be pushed and those skipped, and the first refusal if any).
The source is always the configured default branch — also for a nested
repository whose sync row shows its own checked-out branch — so Promote
publishes the staging-tested branch, never an arbitrary one. Confirming runs
`POST /api/projects/:pid/git/promote` (human-only: a signed-in user with
project write access), which fast-forwards the release branch to the default
branch — never a merge commit — and pushes both branches to every confirmed
remote, so what production deploys is exactly the commit staging tested.
Everything runs under one project git lock: both branches are fetched from
the primary into their tracking refs first, then the route refuses with 409
and sends no push command when the source or target is missing locally, the
source SHA changed since the preview, the target is checked out in the
shared checkout or any worktree, the local source is behind its primary
tracking ref, the local target is not an ancestor of the source, the primary's
tracking target has commits the source lacks, or `target..source` is empty on
a completed delivery. A required inspection that git cannot answer (worktree
listing, ahead/behind or range counts) also refuses: Promote fails closed
rather than treating an unknown state as safe. Otherwise the source commit is
pinned as `refs/board/push-snapshot` and pushed to the primary first, then
each confirmed extra remote in name order — one push per remote with both
refspecs, never forced. When the primary push succeeded, the local target
moves with an old-value-guarded `update-ref` and each pushed remote's tracking
refs for both branches are set to the promoted commit; when it failed, the
local target is not moved and the extras are not attempted. The result lines
per remote show as for Push. A remote that refuses an extra while the primary
already moved is not atomic: running Promote again pushes the same commit
(the empty `target..source` range is only refused once every pushed remote
already tracks the commit), and an up-to-date remote accepts it as a no-op.

## Components and access

| Component                                 | Runtime location                                                  | Persistent scope                      | Repository access                                                                            | Mutation authority                                                                                                 |
| ----------------------------------------- | ----------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| DirectLLM chat                            | CarapaBoard process; HTTP-compatible model API                    | Group or objective conversation       | Read-only through permitted sandbox-backed filesystem tools                                  | Only through explicitly permitted board tools                                                                      |
| CLI chat agent                            | CLI launched by `run-agent.sh` inside the CarapaBox sandbox       | Group or objective conversation       | Mounted repository or conversation worktree is the CLI CWD                                   | May edit the mounted workspace and use the CLI's sandbox tools                                                     |
| Kanban stage agent                        | CLI launched by `run-agent.sh` inside the CarapaBox sandbox       | Task and stage                        | Mounted repository or task worktree is the CLI CWD                                           | May edit the mounted workspace and use the CLI's sandbox tools                                                     |
| DirectLLM filesystem tools                | `fs-tool.sh` commands executed in the effective CarapaBox sandbox | Authorized project from the tool call | Read-only within the primary and configured extra workspace roots                            | None                                                                                                               |
| Board memory reflector                    | Direct runtime selected by `defaults.reflector`                   | Group owning the source transcript    | May inspect repository files read-only to verify a material project claim                    | Returns a validated envelope; CarapaBoard is the only memory writer                                                |
| CarapaBrain assessment                    | CLI launched by CarapaBrain through `run-agent.sh`                | One objective folder                  | Not implied by the objective path; use project tools or tasks when repository work is needed | Writes objective state, reports, dashboards, and may manage board tasks through MCP                                |
| Brain curator and Brain session reflector | Direct OpenAI-compatible calls from the CarapaBrain service       | One objective folder                  | No implicit repository CWD                                                                   | The Brain curator produces a context brief; the Brain session reflector only condenses objective-local reflections |

Tool visibility still depends on project permissions, enabled toolsets, and a
valid sandbox configuration. A DirectLLM binding does not automatically make
every board tool available.

## Choosing a runtime

Choose by the capabilities required for the work, not by whether the project
has a repository.

| Work                                                                  | Preferred runtime                              |
| --------------------------------------------------------------------- | ---------------------------------------------- |
| Conversation, planning, classification, or memory processing          | DirectLLM                                      |
| Small read-only repository search or file lookup                      | DirectLLM with sandbox-backed filesystem tools |
| File edits, shell commands, tests, builds, Git, or browser automation | CLI agent through `run-agent.sh`               |
| Long or complex repository investigation                              | CLI agent, optionally delegated from DirectLLM |

A project without a repository will usually use DirectLLM more often, but it
can still use a CLI harness when its task needs the harness's tools. Conversely,
a repository-backed project can use DirectLLM for fast chat and read-only code
inspection.

The chat offers only runtimes whose provider account is connected. With no
account connected, it shows a welcome panel linking to Provider accounts instead
of the composer, and connecting an account makes its runtimes appear without a
reload (rules in `docs/AGENTS-CONFIG.md`, "Runtimes without a provider account").

A conversation saved on a runtime whose provider account is later removed keeps
that runtime listed in the picker with a "provider not connected" mark (or
"cannot run" for a binding without an endpoint). While another runtime is
available, the composer shows a notice, Send is disabled, and one button switches
to the runtime a new conversation would get; picking any available runtime in the
picker also clears the notice. Retry, question-card answers, plan implementation
and queued prompts follow the same rule: they are not submitted while their
runtime cannot run, and what is pending (the answer, the queue) stays until a
runtime is picked or the provider reconnects. Queued prompts move to the
runtime only when the user picks it (picker or switch button), never when the
conversation is merely opened. The runtime is never switched
without a click, since switching can change the session family. The notice follows the board's
catalog: removing the account in the board shows it at once, while a removal made
in CarapaBox directly shows with the next account poll, up to about 60 seconds
later. Scheduled tasks, cronjobs and Kanban cards with a saved runtime show the
mark in their dialogs only; their runs still fail as before.

## Board memory reflector source profiles

The Board memory reflector always uses the base prompt `prompts/tool-reflector.md`.
CarapaBoard appends one editable source profile according to the meaning of the
reflected transcript:

| Observed source                    | Editable profile                                        |
| ---------------------------------- | ------------------------------------------------------- |
| Interactive DirectLLM conversation | `prompts/reflector-profiles/direct-llm-conversation.md` |
| Interactive CLI conversation       | `prompts/reflector-profiles/run-agent-conversation.md`  |
| Autonomous Kanban task run         | `prompts/reflector-profiles/kanban-task.md`             |

The profiles interpret evidence; they do not redefine what is valuable. Direct
and CLI conversations use the same admission threshold, while the CLI profile
filters operational transcript noise. The Kanban profile treats the task
description as a work order rather than a statement of user preferences and
focuses on durable outcomes, reusable constraints, and unresolved follow-up.

Profile selection describes the source transcript, not the runtime selected by
`defaults.reflector`. The reflector itself remains a board-managed DirectLLM call.
Repository rule files remain execution instructions and are not loaded as
reflector instructions.

## Path vocabulary

Use the following terms consistently in documentation and logs:

| Term                     | Example                                                                           | Meaning                                                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Group folder             | `groups/demo-site/` on the board host; `/workspace/group` in a standalone sandbox | Persistent project data such as transcripts, rules, reflections, and artifacts                                                                        |
| Objective folder         | `groups/demo-site/objectives/obj-123/` or `/workspace/group/objectives/obj-123`   | Persistent state and instructions for one objective                                                                                                   |
| Host repository location | `group.settings.repositoryLocation`, for example `/home/user/src/demo-site`       | Host-side bind-mount source supplied to CarapaBox; never a usable container path                                                                      |
| Container workspace root | `/workspace/demo-site`, `/workspace`, or a configured absolute `workspacePath`    | Repository path inside the effective sandbox and the normal CLI CWD                                                                                   |
| Extra workspace root     | An absolute path from `workspaceRoots`                                            | Extra sandbox path for read-only filesystem tools and, as a read-only section, the chat Files tab; a board admin sets it; a trailing slash is ignored |

For a shared parent-owned sandbox, child projects may resolve beneath the
parent container root, for example `/workspace/<child>`. Always use the
effective sandbox settings rather than constructing a container path from the
host repository location. A trailing slash in `workspacePath` is normalized
when computing the container workspace root.

## Which reflector?

CarapaBoard and CarapaBrain have separate components historically called a
"reflector":

- The **Board memory reflector** reconciles conversation-derived observations
  with group-scoped structured memory. Its LLM receives read-only inspection
  tools, returns a validated memory-operation envelope, and never writes the
  database or files directly.
- The **Brain session reflector** condenses `session-reflections.md` inside one
  objective folder when it exceeds its configured threshold. It is part of the
  objective-agent feedback loop and does not reconcile CarapaBoard's structured
  memory.

Qualify the name in documentation, logs, and architecture discussions whenever
the surrounding subsystem is not already unambiguous.

## Related documentation

- [Agent configuration](AGENTS-CONFIG.md) — Direct and CLI harness bindings and defaults.
- [Rules and memory](RULES.md) — persistent rule layers.
- [System specification](SPEC.md) — overall CarapaBoard architecture.
- [SMART objectives](OBJECTIVES.md) — CarapaBrain integration and objective folders.
