# Slack adapter

Slack is an optional Socket Mode adapter and MCP client of Guardian.
The Portal image runs both adapters on Node LTS. Slack's SDK needs native undici
WebSocket heartbeats; the pinned Bun runtime's builtin undici replacement
[does not provide that surface](https://github.com/oven-sh/bun/issues/37110).
Bun remains the build/test tool, not the Portal runtime. No SDK patch,
runtime installation or operator workaround is required.

## 1. Create the Slack app

Create an app in the Slack API console and:

1. enable Socket Mode;
2. create an app-level token with `connections:write`;
3. grant the bot `app_mentions:read`, `chat:write`, and the history scopes
   needed for the channel types you will allow (`channels:history` for public
   channels, `groups:history` for private channels, `im:history` for DMs or
   `mpim:history` for group DMs); add `reactions:write` for tool reactions;
4. subscribe to `app_mention` plus the message events needed for those channel
   types; and
5. enable **Interactivity & Shortcuts** for buttons; Socket Mode delivers these
   actions without a public Request URL; and
6. install the app to the workspace (reinstall after changing scopes).

Store the bot and app tokens through the CLI:

```bash
fhold portal token slack \
  --bot-token-file /private/path/to/bot-token \
  --app-token-file /private/path/to/app-token
```

Both files must be mode 0600. Do not store the values in Compose environment
variables.

In fhold Admin, **Apps → Slack** presents the same scopes and event
checklist and opens Slack's app console. **Bot tokens → Save Slack tokens** stores
them privately. Both tokens are required initially; afterward either one can be
rotated without re-entering the other. Default access, allowed-user rules and
individual user mappings are in the same Slack section. **Save Slack settings**
does not save another app's drafts. Restart now or later when prompted; enabling
Slack also enables the MCP service it needs.

## 2. Configure a default-deny scope

Configure access through validated stack intent:

```bash
fhold portal access slack --channels C0123456789 --no-apply
```

Values are comma-separated Slack IDs. Every non-empty allowlist must match. A
blocked user always loses access. Configure users alone to allow direct
messages; a DM cannot satisfy a channel constraint. The adapter refuses all use
when both allowlists are empty.

In the revised Admin preview, open **Apps → Slack → Who can use the bot**
and enter the same IDs. Choose Chat only, Read files or Full access under
**What can Slack do?**, then select **Save Slack settings**. Normal bot setup does
not ask you to choose or copy a fhold key; the existing credential remains private
plumbing. Full access requires confirmation. If a required scope or token is
missing, Admin opens and focuses the field that needs attention. The preview has
not yet been live-verified; see the [Admin runbook](../operations/admin-setup-verification.md).

**Different permissions for a person** lets you enter an exact Slack user ID and
choose their permissions with **Save person permissions**, without naming a key.
The user must still pass the
allowlist. Existing mappings retain their credential IDs. Editing saved
permissions affects every use of that identity and requires confirmation;
ordinary edits preserve the existing conversations and bot assignment. **Use bot
permissions** removes an override, not access checks. Existing permission editing
is under **Apps → Saved app connections → Manage**. Key rotation, when needed,
is under **Apps → Saved app connections → App connection keys**; it is not part of bot setup.

## 3. Enable and verify

```bash
fhold credential set-policy slack chat
fhold portal credential slack --credential slack --no-apply
fhold portal enable slack
fhold status
fhold logs
```

`chat` is the safe default for a shared chat platform. `read` additionally lets
the agent inspect non-secret content in `/stash` and `/work`; `full` inherits Assistant tool
permissions and should be used only when both the Slack allowlist and every
permitted user are trusted to trigger state-changing work.

Default `chat` does not grant knowledge reads or task management. If a trusted
personal operator requires those capabilities, assign a separate `full`
credential explicitly to that exact allowed Slack user; mapping does not
replace the channel/user allowlist.

The selected credential is the fallback for every allowed Slack user. Map an
exact Slack user ID to another named credential when that user needs a different
policy:

```bash
fhold credential add support-read read
fhold credential map slack U012ABCDEF support-read
fhold credential mappings slack
```

Remove the override with `fhold credential unmap slack U012ABCDEF`. Channel,
user, and block-list checks still apply; a credential mapping never grants
portal access. The portal receives only a generated keyring for its fallback
and mapped credentials. Guardian OAuth issuer/subject mappings use the same
registry for remote MCP clients; Slack itself continues to use exact
platform-user mappings.

Mention the app in an allowed channel or message it directly when the user
scope permits that. Thread replies retain an opaque, credential-scoped Guardian
conversation handle. Changing a user's mapping starts fresh policy continuity.
Send `/clear` or `!clear` to reset it.

Channel mentions start a threaded conversation. Public answer text streams as
throttled edits in that thread, with a Working indicator while no text is available.
Slack does not expose the ordinary bot typing indicator used by Discord. A compact
tool-status message and reactions provide live feedback; unavailable reactions
are logged without stopping the answer. The requester can use **Stop** to cancel
the current job. The bot keeps checking long jobs and posts the complete answer;
no MCP client or job ID is needed because work takes more than a few minutes. New messages in that
conversation remain queued behind the active request. After a Portal restart,
accepted jobs are inspected again and known reply messages are edited in the
original thread without rerunning the work. Questions and permission controls
are refreshed from Guardian and still require the requester to respond.
See [restart recovery and delivery limits](restart-recovery.md).

Questions and permissions appear as interactive blocks in the same thread.
Only the requester can answer or stop the job, including when users share a
credential. Questions support sequential questions, multiple selections and
free text where allowed. Permission buttons offer only the decisions allowed by
the credential policy; chat text never approves work. Long request text is split
into messages instead of hiding details. Answers resume the existing job through
Guardian MCP. Finished controls are cleared. No slash commands are required.

Continuity state is stored at `data/portal/slack/portal.db`.
Existing conversation handles are preserved; delivery receipts use an additional
private table in the same database. Its health check follows the current platform connection rather
than remaining healthy after the first successful login. The SDK owns reconnects;
a disconnected bot does not stop the Assistant.

Existing bot/app token files can be configured through `fhold portal token`
with `--no-apply`. Keep those files private and configure fhold's own allowlist
and credential mappings before enabling Slack.
Verify Socket Mode login, an allowed message, a denied user/channel, and the
configured policy independently; healthy containers alone do not prove them.
