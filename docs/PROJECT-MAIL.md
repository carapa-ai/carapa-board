# Project mail client

Project mail requires the mail plugin
([carapa-mail-plugin](https://github.com/carapa-ai/carapa-mail-plugin)) cloned into the board checkout as
`plugins/mail` (see `plugins/mail/README.md`). Without it the board boots
without mail routes, tools, or settings keys.

Email-enabled projects have a Mail tab in the shared Chat/Kanban right pane and
in the objective workspace pane. The Mail tab and the Carapa-Mail section of the
project settings (Integrations tab: enable CarapaMail and configure the
project's token) come from the mail plugin's UI (`plugins/mail/ui/`). Without
the plugin neither exists. The tab's in-memory drafts are keyed by user and
project and are not cleared on logout, so a previous user's drafts stay in
memory until the page is reloaded.

The browser communicates with Board; Board uses that
project's token to reach the configured `CARAPA_MAIL_MCP_URL`. No mailbox
credentials are sent to the browser.

Explicit project viewers can browse folders, search, read filtered plain-text
messages, and download attachments. Editors and owners can also compose/reply,
mark read/unread, star/unstar messages, and move selected messages when the
account permits those operations — starring uses the same organize permission
as marking read. Viewers see stars (and the Starred-only filter) but cannot
change them. Administrators follow the existing project administration boundary;
other users' personal main projects remain private. Chat-only participants have
no mailbox access. These permissions are enforced by the API as well as the UI.

Reply uses Reply-To (falling back to From), quotes the message, and supplies
In-Reply-To/References when valid message IDs are available. Opening a message
marks it read for editors/owners only. Move to Trash uses the IMAP special-use
folder; accounts without that metadata prompt for an existing destination.
There is no permanent-delete operation in this client.

Drafts and navigation remain in memory per signed-in user, project, and account
across pane/route switches. Reloading the app discards them; signing out clears
them. Failed sends retain their draft. Sends and mailbox mutations are never
automatically retried; after an interrupted send, check delivery before manually
trying again. Sent-folder copies depend on the provider's existing behavior.

## Agent access over MCP

The mail module declares no relay token: the project's CarapaMail token never
reaches the sandbox (no `CARAPA_MAIL_MCP_TOKEN` env var, no `carapa-mail`
relay-token scope in CarapaBox). Agents reach mail only through the board MCP
server's allowlist; the Mail tab, the MCP mail tools and the direct-LLM mail
toolset all call CarapaMail server-side with the project token.

Agents running for a mail-enabled, non-main project (objective, kanban and
Claude/Codex/pi chat runs) get these tools from the board MCP server:
`carapamail_list_folders`, `carapamail_list_emails`, `carapamail_read_email`,
`carapamail_search`, `carapamail_download_attachment`, `carapamail_move`,
`carapamail_mark_flagged` and, once CarapaMail offers it, `carapamail_save_draft`.
They always act on the run token's own project's
mailbox; `project_id` is not a parameter and a call naming one is rejected.
`carapamail_mark_read`, `carapamail_send` and `carapamail_delete` are offered to
no agent — neither over MCP nor in the DirectLLM `mail` toolset: marking read and
sending stay human actions in the Mail tab (the board's `read-state` and `send`
routes call them directly), and deleting has no board route at all. List-accounts
and stats stay DirectLLM-only, and
the main agent, mail-disabled projects, human and OAuth tokens get no mail tools
over MCP. CarapaMail still enforces the account's own permissions per token. The
tool list is discovered from CarapaMail when the MCP session starts (5 s limit);
if it is unreachable the session starts without mail tools and a later session
retries. Use a dedicated mail project for agents that process mail.

## API and rollout

All `/api/projects/:pid/mail` endpoints require an authenticated Board user and
the normal device request signature. Reads use `GET accounts`, `folders`,
`messages` (optional `query`, `page`, and `flagged` — only the literal `true`
is accepted, anything else is a 400; when set, only starred messages are
returned, for both listing and search), `messages/:uid`, and `attachment`.
Account IDs are explicit; folder defaults to INBOX. Mutations use `POST send`,
`read-state` (`uids`, `seen`), `flag-state` (`uids`, `flagged`), and `move`
(`uids`, `destination`). Responses use camelCase. Attachments pass through CarapaMail's security gate, then Board's
same-origin download proxy with a 25 MB streaming limit and no redirects. The one
exception is `POST forward` (Send to project): it is a UI-only session route with no
device request signature and no MCP exposure; it hands a mail with selected
attachments to another project's chat agent as a new conversation.

Deploy the CarapaMail changes before the Board changes. CarapaMail adds
`carapamail_mark_flagged` (IMAP `\Flagged`, same per-account receive permission
as `carapamail_mark_read`), a `flagged` boolean on every item of
`carapamail_list_emails` / `carapamail_search` and on `carapamail_read_email`,
and an optional `flagged` filter on list and search, plus
`carapamail_mark_read`, folder `specialUse`, reply metadata on message reads, and
optional validated `inReplyTo`/`references` on `carapamail_send`. Existing tools
and callers remain compatible. No database migration is needed. Stars live in
the mailbox, not in the board database. While the deployed CarapaMail does not
yet report `flagged`, the Board UI hides the stars, the Star/Unstar actions and
the Starred-only filter instead of showing every mail as unstarred; an older
CarapaMail also silently ignores the unknown `flagged` argument.

The first version supports one recipient, plain-text compose, and attachment
downloads. HTML composition, CC/BCC, reply-all, outgoing attachments, background
synchronization are outside this version.

Objective mode shows the same project-level Mail tab as Chat/Kanban. It is not
scoped to an objective, and the draft and navigation state are shared with
Chat/Kanban.
