# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 07.12.2026

Bundles mail plugin 0.1.0, whiteboard plugin 0.1.0 and docling plugin 0.1.0.

### Added

- Plugins: the Board now loads build-time plugins from `plugins/` (rebuild the image to add one; the container's root filesystem is read-only). `DISABLED_PLUGINS` in `.env` switches a plugin off without a rebuild, `PLUGINS_DIR` changes the scan folder, and each plugin has its own version and README. Plugins can add tabs to the chat workspace, fields to project settings → Integrations, settings and tools. See `docs/MODULES.md`
- Whiteboard plugin (optional): a shared whiteboard per project that you draw on and agents draw on through `whiteboard_*` tools, with a searchable board browser that scales to thousands of boards. Turn it on per project with "Enable the whiteboard" in project settings → Integrations (off by default); agents can open a board in your Whiteboard tab
- UI languages: English, German and Romanian, selected in Account → Appearance → Language. Extra language packs can be dropped into the Board's `data/locales/` folder and are picked up without a restart
- App tab in the chat workspace: shows the project's published app (or the sandbox's own web route when nothing is published) in a live frame that stays alive while you navigate the Board and reopens on the page you left. It has an origin-locked path bar, and a `show_in_app` tool lets agents point it at a page
- Pick an element in the App tab: click an element of the running app to send it to the chat as context. A drop-in `app-bridge.js` makes your own app cooperate; the chat agent also sees what the active workspace tab shows
- HTML Visual mode in the Files tab: edit an HTML file in place on its rendered page (scripts switched off) with byte-preserving source changes. Edit text, links and images, add paragraphs, list items and table rows with Enter, indent list items with Tab, delete, copy, paste (including formatted paste), drag to move, undo and redo, use the arrow keys to move the selection, and dictate. The selected element travels to the chat as a chip and the Source toggle jumps to its source lines. An Editor help popup lists the keys, and the preview bar has Download and Print buttons
- File editor: an open preview or editor shows changes made on disk within two seconds, merges non-overlapping edits into your unsaved draft instead of showing a conflict, and saves your draft before a chat message about the open file is sent
- Files tab: select several files and folders in list or grid view to move or delete them together, see last-changed dates on rows and on the Repo, extra-mount and extra-root sections, and delete task recordings. Markdown frontmatter tables wrap long values to the pane width
- Prompt navigator rail on the left of a conversation: a tick per prompt with a preview of the prompt and final answer, quick jumping, and personal prompt bookmarks with a bookmarked-only filter
- Remote MCP connections (Admin → MCP connections): add, edit and remove remote OAuth MCP services from the UI, choose which projects may use each one in a project tree, sign in with an OAuth login that returns to the Board by itself or with an access token for bearer-only servers, and set a per-service switch to have the Board ask you to confirm actions the service requests. Confirmations arrive as a notification with Confirm and Decline buttons
- MCP App views inline in chat: when an agent calls a tool of a connected MCP service that ships an interactive view (Claude Code, Codex, Pi and Antigravity), the view renders under the tool call in an isolated frame, can call its server's tools and fills the composer draft. `list_tasks` shows a native stage grid with drag and drop on hosts that support MCP Apps
- Board MCP server speaks the MCP 2026-07-28 stateless protocol next to the 2025 sessionful one, sends `iss` on every OAuth authorization redirect, and accepts OAuth client metadata documents
- Pull / merge request mode: set "Finished cards" to "Open a pull / merge request" in project settings and a finished card pushes its task branch and opens a request instead of merging locally. The Board checks the host every 10 minutes (`MERGE_REQUEST_POLL_INTERVAL_MS`), completes the card when the request is merged, and sends it back to coding when a reviewer asks for changes. Works for GitLab and GitHub, manual completion and A/B winners
- Release branch and Promote: a project can set a Release Branch, and the Changes tab then shows its own sync row with a Promote action that fast-forwards it to the default branch and pushes
- Changes tab: stage, discard and commit changes in nested repositories (with a sync row and a one-time remote confirmation for each), push and fetch every remote you confirmed, discard unstaged changes per file or all at once, and see linked repositories in a worktree chat
- Parked cards: a one-click Merge for a card that is waiting for approval, and conflict rework when a card is completed manually
- Issue write-back: an imported GitLab or GitHub issue gets a "done" comment, optionally closed, when its card is merged (project setting "Write back to issues")
- Stage alternatives: a project can make one stage alternative the default for its stage with one checkbox (for example Review runs `review.b`), a child project can choose its own, and the base stage is listed as alternative A
- Testing: the shared Testing prompt may pass with a "Baseline failure" list when the only failing tests already fail on the base commit; a Testing pass is kept when only the default branch moved before Review; the board owner sees a notice when a project has no Testing or Review stage
- Web Push for browsers and iPhone Home Screen web apps without Firebase: set `WEB_PUSH_SUBJECT`, then turn on "Notifications on this device" in Account → Devices. `notify_user` reaches these subscriptions too. See `docs/web-push.md`
- Android app from your own Board: the Board serves a release-signed APK for download, and Account → Devices shows an install code for it
- Quiet hours in Account → Devices: pushes inside your window wait and arrive as one summary, with an option to let urgent alerts through. A project owner or board admin can allow agents to send urgent pushes during quiet hours
- Account deletion: users can request deletion of their own account in Account → Security; admins approve it (handing over or deleting the user's projects) or reject it with a reason. Admins can also give an ownerless project a new registered owner from Users & Roles
- Default models per user: each user can override the user-facing default models in Account → Preferences, and admins manage the board-wide Default models in the admin overlay. Defaults follow the provider accounts you have connected
- Provider accounts shows how to install a sign-in CLI that is missing and disables Connect until it is installed. A conversation whose model's provider account was removed is marked, and Send is blocked until you choose another runtime
- Direct LLM: lists the models of connected ChatGPT, Anthropic, OpenAI and Mistral accounts, retries once without a sampling parameter the endpoint rejects, retries a rejected `reasoning_effort` with the nearest supported level, and shows the provider's real error instead of a bare 503
- Memory telemetry: content-free recall metrics are written locally to `telemetry/recall-metrics.jsonl` (turn off with `CARAPA_TELEMETRY_LOCAL=off`); OTLP export is opt-in with `CARAPA_TELEMETRY_EXPORT=otlp` and an endpoint. See `docs/TELEMETRY.md`. Automatic memory also pauses while its provider account is not connected
- Personal main project sandboxes can read the group folders (transcripts, artifacts, rules) of every project their owner may reach, read-only, through `PROJECT_MOUNTS`
- Agent tools: `create_task` can attach files from the caller's artifacts and accepts `project_id` as an alias of `target_project`; `ask_project_agent` can hand over files and, with `conversation_id`, steer a follow-up into the running ask or queue it as the next one; Antigravity agents can use `memorize`, `notify_user` and `propose_changes`
- Mail plugin (optional): "Send to project" in the Mail tab hands an open mail with its attachments to a new chat of another project's agent, and mails can be starred
- Optional document converter hook: a plugin can convert documents for knowledge uploads, WhatsApp and Direct-LLM attachments
- Docling plugin (optional, [separate repository](https://github.com/carapa-ai/carapa-docling-plugin), bundled in the published image): converts PDF, Word, PowerPoint, Excel, HTML and image attachments and knowledge documents to Markdown through a docling-serve sidecar, and gives agents the `convert_document` tool. Turn it on with `ENABLE_DOCLING=true` and the Compose overlay `docker-compose.docling.yml`
- Chat composer keeps your runtime pick, new-chat settings and attachments across navigation, suggests `/compact`, sends text typed after `/compact` as the next message once compaction finishes, and renders `file:///` links as working project-file links
- Chat list and sidebar: last-activity times and an accent bar on the active conversation, a project-sharing filter popover, a wider and resizable desktop sidebar, Ctrl/Cmd+B to toggle the sidebar and Ctrl/Cmd+K to focus project search, activity of child projects rolled up on collapsed parents, and project menu actions for the sandbox
- Task detail dialog: two panes with a properties sidebar, a stage switcher and live phase in the header, Stop/Queue, re-run, copy link and previous/next task shortcuts, properties saved as soon as they change, and a pinned error banner
- Project settings: a grouped navigation rail, unsaved-state and error dots per tab, collapsed advanced sandbox overrides, and an Add project dialog that previews and validates the folder slug
- Browser tab remembers interactive mode and maximize per session and lists open browsers of your other conversations
- Live Mode shows a microphone level meter
- Task failures say why a task's sandbox was killed (for example "out of memory, 10 GB limit") instead of only "Run directory disappeared"
- Windows with WSL2: an install guide (`docs/INSTALL-WSL.md`), and the quick installer detects a broken gVisor runtime and suggests a NAT fix. `quick-install.sh --images prebuilt` pulls published images instead of building them

### Changed

- Automatic memory (`ENABLE_MEMORY_REFLECTOR`) is now on by default. It is skipped with one warning per start while `defaults.reflector` is unset; set `defaults.reflector` and `defaults.observer` to a `direct` binding to use it, or set `ENABLE_MEMORY_REFLECTOR=false` to keep it off
- Chat pickers offer only runtimes whose provider account is connected, and show a welcome panel when none is. Set `PROVIDER_ACCOUNT_GATING=false` if your api-relay serves its routes from environment keys instead of provider accounts
- Upgrade note: project mail is now a plugin. The Mail tab, its settings and its routes come from the mail plugin, so install it in `plugins/` to keep them (settings are documented in its README). Mail projects' sandboxes no longer receive the CarapaMail relay token: agents reach mail only through the Board's allowlisted tools, and no agent gets send, delete or mark-read
- Upgrade note: the optional code-graph integration is no longer part of the Board. It ships as a separate plugin with its own Compose override and guide, and the quick installer no longer sets it up
- The built-in Python document bridge is removed; document conversion now goes through the optional document converter hook, for example with the docling plugin
- Knowledge Hub is back in the avatar menu as an unlabeled first group visible to every user, and the Knowledge Hub itself has URL-synced collection and document links, a resizable Properties pane, card counts and quick actions, better search and sorting, and clickable tags
- The Account page uses the same grouped vertical navigation as project settings; its Profile, Appearance, Security, Danger and default-model cards are reorganised, and Android pairing is collapsed by default
- The Sandboxes sidebar section is collapsed by default with inline status and a quick action, and New chat moves into the top navbar on mobile and when the chat list is collapsed
- App start opens your last project across re-logins and falls back to your main project instead of a child project
- Sidebar and chat list: project rows move status and offline indicators to a trailing slot, the chat list leads with the conversation title and shows quiet metadata and a revealed actions menu, and Kanban run controls and the + New menu appear only in Kanban mode, with a confirmation for Stop All
- Chat user bubbles show a relative time ("just now", "5 minutes ago"), the prompt rail overlays the chat padding instead of narrowing the transcript, and the streaming activity indicator is blue
- An idle Board page no longer makes Chrome redraw continuously: running status dots are steady instead of pulsing and blur layers over scrolling content are gone
- The quick installer installs Claude Code by default, seeds its catalog entry, and ends with next steps that send you to Board → Provider accounts; it now exits non-zero and names the problem when a required or requested part fails
- Project folders no longer get `GEMINI.md` linked to `AGENTS.md`
- Board tool errors give agents a short database reason instead of the raw SQL query and its parameters
- The Board refuses a task priority that is not an integer with "priority must be an integer" instead of a database error
- A stage's "Persist agent session" setting again decides whether its runs resume the stage's previous session
- A coding run that reported completion now ends even when the agent left a background task running
- The live browser viewer is paired with CarapaBot's Playwright CLI 0.1.25 (`playwright-core` 1.66.0-alpha-2026-11-18), the version CarapaBox 0.2.0 ships

### Fixed

- A Board without the browser viewer files no longer leaves the Browser tab on "Connecting…" forever: the image build fails, startup logs an error, `/browser-viewer/*` misses answer 404 instead of the SPA, and the tab shows that the viewer is missing
- A late Stop no longer aborts the next turn or relabels a conversation that already finished; Stop during runner preparation or admission cancels the turn there, and a retried Stop acknowledges only the run it targeted
- A finished run no longer applies a stage move requested for an earlier run of the same card, so the card reaches Completed and merges instead of silently returning to Backlog
- A card approved for merge is not merged into the default branch after you move it out of the initial stage, merge-protected cards report a per-card failure in bulk moves, and the merge commit reported by a branch merge is stored with the task
- A task shows a notice when the after-merge hook fails after a merge, and a stopped project or paused card no longer loses its pending merge
- A chat run that ends on an unanswered question counts as a successful turn waiting for input, stops persona handoffs, and is classified the same in live runs and after recovery
- Answered question forms stay answered and restore their picks and typed answers, including multi-select questions with equal headers and labels with trailing spaces; question text renders as Markdown
- Stopping or failing auto-compaction keeps the session and writes no summary, and the next turn after compaction starts a fresh provider session
- A stopped or recovered run with a cut-off last line keeps its streamed text, and a failed follow-up to a Direct-LLM turn no longer blocks later follow-ups
- Direct-LLM chats no longer send an empty assistant message to the provider, so a thinking-only turn does not break every later turn with "input message N must contain content"; a tool the model list cannot convert is skipped instead of failing the list
- Deleting a conversation also erases its imported session-transcript files, including those inside weekly archive bundles and next to unrelated oversized members
- A sandbox agent can no longer freeze the Board or redirect its file access by planting a FIFO or symlink in a run folder, browser-session folder, uploads folder or run file; run launch, run history copy and uploads now go through pinned directories with size caps
- Direct-model chats only send attachments that live in the project's own upload directory, and routes refuse traversal-shaped project folder parameters
- Push notifications stop reaching deactivated, unapproved or expired devices
- The Android lock screen without an app PIN can be released with the phone's screen-lock PIN, Live Mode on Android hears the next phrase after a reply ends, Escape never acts as Back on Android, and the OTA update dialog does not reappear right after "Restart now"
- Mail projects, Now and the notification bell: Dismiss all works for confirmation-only lists, the Now list ignores a click when its row moved a moment earlier, and a merge approval is checked off the decider's Now list when denied or merged
- Task detail tabs follow the current task, unstarted tasks open on Details, and a header re-run keeps your composer draft
- Failed submits restore the runtime pick, memory level and attachments to the composer on screen, and a fork's first send that is rejected restores the prompt
- Tool cards render multi-line Antigravity and ACP shell commands, backtick commands and tool calls that only have a finished event correctly, and After answering an Antigravity question the chat shows "Thinking…" instead of an empty "Completed" card
- Harnesses that report their own models (Antigravity) appear in the picker, discovered models offer the full effort range (Claude Code accepts `xhigh` and `max` for every Claude model), and Antigravity sign-in instructions match CLI 1.5
- Memory reflector ranges survive model endpoint outages, and the retry window is measured from the first failure
- A per-user main's mounts leave out symlinked or non-directory folders, a pending project-mounts restart survives a Board restart, running sandboxes get a fresh agent token at boot, and group mounts are verified after a project is moved to a new parent
- Changing the mail relay token twice quickly leaves the latest token in CarapaBox, and merge request comment checks that overlap an account change are discarded and rerun; GitLab access-token bots no longer trigger rework, and only writers can ask for it
- Quick installer: Claude, Codex and Antigravity work out of the box, the egress relay is told which port Box listens on (`CARAPA_BOX_URL`), the Box audit log folder is created as the deploy user, and the footer no longer aborts when no optional component is selected
- Account menu and sidebar polish: the Danger tab is hidden for personal main projects, the account deletion request is shown at login, project titles wrap instead of clipping on mobile, and sidebar rows clear hover highlights after a pointer closes the menu
- The Files tab and previews: text previews stop polling the sandbox, a disk read begun before your own save no longer overwrites the editor, and chat worktrees without a Workspace Path now list their files
- Imported conversations, Run History and weekly archives no longer read oversized or linked files, and Docker image builds retry a transient mirror error
- Native HTTP no longer builds a response body for 204, 205 or 304, which broke deletes in the Android app
- Every counted string uses correct plural forms, dates and relative times follow the UI language, and the login screen returns to a built-in language after logout
- Plugin tools accept an attachment path exactly as a run's prompt shows it (the run's own copy) and read the project's upload of that name

## [0.1.0] - 22.11.2026

First public release. CarapaBoard is a personal AI work assistant: you chat with
agents in your projects and can optionally hand work to a kanban board that
tests and reviews it. Its agents run in Docker sandboxes managed by
[CarapaBox](https://github.com/carapa-ai/carapa-box).

This is an alpha. Configuration variables, API and MCP tool contracts and the
database schema can still change between 0.x releases, and migrations run
forward only: back up `store/` before every update and read this file first.

### Requirements

- Linux host with Docker Engine and `docker compose`
- CarapaBox 0.1.0, installed and started before the Board (it provides the
  `egress_proxy` network and the `carapa-bot:<version>` sandbox image)
- `docker login dhi.io`, because the images build on `dhi.io/bun` base images
- gVisor (`runsc`) and CarapaBox's `carapabox-agent` AppArmor profile, for the
  shared browser sidecar
- PostgreSQL is bundled in `docker-compose.yml`; no separate database is needed

The recommended way to install is the setup skill: open the checkout in Claude
Code and run `/setup`, or ask another coding agent that reads `.claude/skills`
or `.agents/skills` to set up Carapa. It installs CarapaBox and the Board,
connects provider accounts and configures and tests each agent you choose. The
quick installer (`.agent/skills/setup/scripts/quick-install.sh`) and the manual
steps in the README remain available. `.agent/skills/setup/scripts/uninstall.sh`
removes an installation again (it only shows its plan until you pass `--yes`).

### Changed

- `docker-compose.yml` publishes the Board (3000) and PostgreSQL (5433) on
  `127.0.0.1` only. Set `CARAPA_BOARD_BIND=0.0.0.0` (or a LAN address) and
  `CARAPA_BOARD_DB_BIND` in `.env` to publish them elsewhere. The quick
  installer's Board override follows the same rule, also publishes on the Docker
  host gateway for CarapaBox's health check, and points CarapaBox's egress relay
  at `carapa-board:3000`. A manual install needs the same relay settings
  (README, _Network access_).
- `CORS_ORIGIN` unset now means same-origin only, plus the Android/Capacitor
  origins (`http://localhost`, `https://localhost`, `capacitor://localhost`),
  instead of every origin. `CORS_ORIGIN=*` still allows every origin and logs a
  warning at startup.
- Upgrade note: a deployment that is reached from the LAN, or from another
  browser origin, must now set `CARAPA_BOARD_BIND=0.0.0.0` and, if it relies on
  cross-origin access, `CORS_ORIGIN` in its `.env`.

### Added

- **Kanban board** with a configurable stage pipeline per project (queue,
  active, testing, review and done stages), each stage with its own agent,
  model and prompt
- **Task execution**: shared, branch or per-task worktree checkouts; task
  dependencies; steering and interrupting a running task; interrupted tasks
  continue after a Board restart; Testing and Review stages return structured
  verdicts; A/B experiments across variants of a task
- **Chat** with project conversations, optional per-conversation worktrees and
  merge controls, and export of a conversation as static HTML
- **Agent harnesses** behind one run protocol: Claude Code, Codex, Pi, OpenCode,
  Cursor, Hermes, Muse Code, Grok Build, Mistral Vibe, OMP, Prime Agent and
  Antigravity, plus a Direct mode that calls an LLM API without a CLI harness.
  Sign-ins are connected once in **Provider accounts** and never copied into
  the sandbox
- **Importers** for existing Claude Code and Codex conversations and memories
- **Projects and subprojects**: each project gets its own sandbox with only its
  own folder mounted; a parent project can share a workspace sandbox with its
  children
- **Multi-host execution**: a Board can act as a hub for CarapaBox runners on
  other machines, with per-project placement and browser viewer and shell tabs
  for remote projects
- **Memory**: `memorize`, `recall` and `forget` tools for agents, with facts
  that are versioned over time instead of overwritten
- **Privacy modes** per project, which limit cross-project memory reads and
  which helper LLM calls may leave the machine
- **Knowledge bases** shared across projects, with tags, thumbnails and document
  references in the chat composer
- **Scheduled tasks**, cronjobs and dataset tasks
- **Project mail** through [CarapaMail](https://github.com/carapa-ai/carapa-mail),
  with per-project accounts
- **Cost reporting** for chat and task runs
- **Artifacts and apps**: topic-scoped artifacts, publishing a project app for
  browser access from outside, a shared browser sidecar, and file previews for
  images, video, audio and JSON
- **Voice** (needs your own speech services): Live Mode for hands-free
  conversations, text-to-speech with replay, and meeting recording with
  real-time transcription
- **AI personas and teams** with avatars, per-conversation persona modes and
  handoffs
- **Multi-user** accounts with project roles, device approval and share links
- **Sidebar "Now" view** of what needs your attention
- **HTTPS from first boot** with a local CA (`store/certs/ca.crt`) that you can
  import into your browser; see `docs/tls-cert-trust.md`
- **Light and dark themes**

### Off by default

Enable these in `.env` when you need them:

- `ENABLE_MEMORY_REFLECTOR`: automatic memory extraction from transcripts. It
  needs its own model (`defaults.reflector` in `board_agents.jsonc`); the setup
  skill asks whether to turn it on
- `ENABLE_GITNEXUS`: code-graph integration, used together with
  `docker-compose.gitnexus.yml`
- `AUTO_RESTART_OUTDATED_SANDBOXES`: restarts idle project sandboxes onto
  rebuilt images, one at a time
- `ENABLE_OBJECTIVES` and `ENABLE_WHATSAPP`: need CarapaBrain and CarapaWaLink,
  which are not public yet (see Known limitations)

The Board warns at startup when HTTP authentication is disabled.

### Removed

- Data written by pre-0.1.0 development builds is no longer upgraded on read:
  testing verdicts missing from run history, objective cost metrics seeded from
  `state.json`, persona emotes read from the filesystem when no manifest was
  stored, and flat Cursor "Stuck on" error messages rendered as a Bash block.
  Such old records show less detail instead of being converted.

### Security

- Agents have no Docker access: only CarapaBox talks to Docker, and it starts
  only admin-defined stacks under OPA/Rego command policies
- Git credentials never enter the sandbox: pushes run in a short-lived sidecar
  container with the SSH keys mounted read-only
- Sandboxes get short-lived, project-scoped agent tokens, separate from the
  master API token, and limited to the tools and stages they need
- Viewer accounts are read-only across tasks, cronjobs, datasets, settings,
  artifacts and git push
- File operations on uploads, artifacts, transcripts and generated files refuse
  symlinks that point outside their directory
- Secrets and private keys are redacted from logs
- The image has no known HIGH or CRITICAL vulnerability findings at release

See `docs/SECURITY.md` for the full model and `SECURITY.md` to report a
vulnerability.

### Known limitations

- Objectives (CarapaBrain) and WhatsApp (CarapaWaLink) are coming soon; their
  repositories are not public yet, so the quick installer refuses
  `--with-brain` and `--with-whatsapp` (exit 2) unless `--git-base` hosts them
- The Android app is source only: there is no Play Store release or APK
  download, and building it needs your own Firebase project
  (`docs/fcm-setup.md`)
- Claude Code, Codex and Pi are verified end to end by the setup skill. The
  other harnesses have setup recipes in
  `.agent/skills/setup/references/agent-runtimes.md`, marked where they have not
  been verified yet; OpenCode is not wired to the provider relay
- Live Mode, text-to-speech and meeting transcription need speech-to-text and
  text-to-speech servers that you run yourself (`LIVE_STT_API_URL`,
  `TTS_API_URL`)

[Unreleased]: https://github.com/carapa-ai/carapa-board/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/carapa-ai/carapa-board/releases/tag/v0.1.0
