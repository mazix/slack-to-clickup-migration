# Slack → ClickUp Migration Center

[Türkçe kurulum rehberi](docs/KURULUM.md) · [Data handling](SECURITY.md) · [Configuration example](wrangler.toml.example)

Move Slack self-notes, one-to-one conversations, group DMs and channels into ClickUp Chat. This self-hosted Cloudflare Worker uses OAuth for each user and D1 for permissions and delivery tracking. The interface is in Turkish.

**Try it offline.** Download the repository ZIP, extract it and open [preview.html](preview.html) in your browser. No account or installation is required. For real transfers, deploy [worker.js](worker.js) and follow the [setup steps](#cloudflare-setup).

| Source | Who starts the transfer | What to check |
| --- | --- | --- |
| Self-notes | The signed-in owner | Preview the selected messages and attachments. |
| Direct and group messages | A conversation participant | Each other author needs an active DM grant for their messages. Group transfer requires full group mode. |
| Channels | A migration administrator | A member authorizes the source channel. The scan identifies eligible authors who must approve before transfer. |

A transfer posts new messages under the corresponding ClickUp accounts. It does not backdate messages or delete anything from Slack. Test in a dedicated destination before moving real conversations.

## Preview and branding

Open **preview.html** locally. It runs on sample data and has no access to Slack, ClickUp or D1. Choose **Paneli dene** to explore the dashboard, or connect the simulated accounts one at a time. **Marka ve kod** lets you change the name, logo and primary button color and export a customized worker.js. The editor accepts PNG, JPEG and WebP files up to 140 KiB. The image stays in your local copy. Keep customized builds outside the public repository.

For a shared codebase, configure the following Worker variables separately for each installation. Variables override built-in branding. Use a square icon beside the company name.

| Variable | Value |
| --- | --- |
| COMPANY_NAME | Display name. The default is Migration Center. |
| COMPANY_LOGO_URL | Optional direct HTTPS image URL from a trusted host. If empty, the company name appears by itself. The browser loads the file from that origin. For offline branding embed a local logo with the editor instead. |
| BRAND_COLOR | Six-digit hex such as #5941ce. The primary button chooses a dark or white label. |

These settings never grant access. Change **ALLOWED_EMAIL_DOMAIN** to configure the single permitted email domain. Assign a separate D1 database and different keys to each organization.

## Cloudflare setup

1. Create a module Worker with **worker.js** and bind a D1 database named **DB**. The application creates its tables as needed. Set a cron trigger of `*/15 * * * *` for cleanup. The cron handler never sends messages.
2. Set **APP_ORIGIN** to the exact HTTPS origin without a trailing slash. Configure **SLACK_TEAM_ID**, **CLICKUP_WORKSPACE_ID** and **ALLOWED_EMAIL_DOMAIN** (for example, example.org). Use **MIGRATION_ADMINS** for the comma-separated list of administrators. An empty list grants no admin access.
3. Create Slack and ClickUp OAuth applications. Register **APP_ORIGIN/callback/slack** and **APP_ORIGIN/callback/clickup** with the respective providers, replacing APP_ORIGIN with the actual origin. Configure **SLACK_CLIENT_ID** and **CLICKUP_CLIENT_ID**.
4. Use Worker secrets for **SLACK_CLIENT_SECRET**, **CLICKUP_CLIENT_SECRET**, **SESSION_SECRET** and **MIGRATION_KEY**. Generate two independent random values for the last two, each at least 32 characters. Keep them out of the repository. Changing the session secret invalidates sessions. Changing the migration key makes stored grants unreadable.
5. Configure Slack user scopes im:read, im:history, users:read, users:read.email, files:read, channels:read, channels:history, groups:read and groups:history. Use **ENABLE_GROUP_DMS=false** to disable group chat. The default **list** mode adds mpim:read. Full group chat support uses **true** and adds both mpim:read and mpim:history.
6. Publish to an isolated test workspace first. Use two accounts to check identities, visibility, grant revocation, attachments and duplicate prevention before a production rollout. Keep your existing D1 database and the same keys when upgrading within one organization.

## Behavior and limits

- The connection screen offers an independent ClickUp sign-in without DM consent. A DM grant applies across shared direct and group conversations. It lets other participants transfer that author’s messages under the author’s ClickUp identity for seven days. The admin view does not list DM content.
- A channel grant runs for seven days and covers history up to its approval time. After scanning, all eligible authors must grant access for that channel. The admin must start the transfer and keep the browser tab open.
- Sign-out ends the current session. Reconnecting, checking a grant or refreshing Slack credentials does not extend a grant. Revocation blocks subsequent requests. An in-flight request may finish. Previous grants keep their original deadlines and conditions.
- **İzni doğrula** checks the owner's stored permission and provider identity. It does not send a test message or guarantee that a future write will succeed.
- The Worker stores encrypted credentials and job metadata in D1, plus delivery receipts for duplicate prevention. Rotating Slack credentials are refreshed on demand when Slack supplies a refresh token. Lost provider access can require reauthorization. The Worker processes message text and attachments during a transfer. Restrict dashboard, D1 and secret access.
- ClickUp receives new messages. Shared messages include the original author and timestamp in the text. Self-notes omit this header. Individual attachments are limited to 20 MiB, with at most 10 per message. File contents are not scanned. Some message types or external files are skipped. Check review items before retrying.

## Tests

With Node.js 24, run `npm test` in this folder. No packages need to be installed. Tests use in-memory SQLite and mock provider responses. They do not deploy the Worker or validate real provider accounts. The included preview contains a copy of the release code. Export a newly branded build from a matching preview version, or work directly with worker.js and environment settings.

## References

[Slack brand assets](https://slack.com/media-kit) · [ClickUp brand assets](https://clickup.com/brand) · [Slack token rotation](https://docs.slack.dev/authentication/using-token-rotation/) · [ClickUp OAuth](https://developer.clickup.com/docs/authentication)

Slack and ClickUp marks identify the products involved. Their owners retain their trademarks. No endorsement is implied.
