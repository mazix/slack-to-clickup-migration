# Slack → ClickUp Migration Center

[Türkçe kurulum ve geçiş rehberi](docs/KURULUM.md) · [Data handling](SECURITY.md) · [Configuration example](wrangler.toml.example)

Move Slack channels, direct messages, group DMs and notes to yourself into ClickUp Chat, with threads and files, and leave Slack cleanly. A self-hosted Cloudflare Worker with OAuth for each person and D1 for permissions and delivery tracking. The interface is available in Turkish and English.

**Try it offline.** Download the repository ZIP, extract it and open [preview.html](preview.html) in your browser. It runs the real interface on a sample company, with no account and no network access. Switch between the sign-in screen, an employee and the migration owner in the top bar.

| Source | Who starts the transfer | What it needs |
| --- | --- | --- |
| Channels | A migration administrator | One member allows the channel. Every other author allows their own messages, or the migration owner does it for those who are connected, or the administrator decides not to wait. Channels that are archived in Slack or have messages in ClickUp already also need the administrator's decision. |
| Direct and group messages | A participant | Each other author's DM permission, or the choice to post their messages from one's own account with their name. |
| Notes to yourself | Their owner | Nothing else |

## What to expect

- **Transfers run without a browser.** A cron trigger continues started transfers every minute. An open page adds speed and shows progress live.
- **Limits are waited out.** The Worker reads ClickUp's quota headers, pauses in time and continues by itself. ClickUp allows 100 requests per minute and token on Free, Unlimited and Business, 1,000 on Business Plus and 10,000 on Enterprise.
- **One bad message never blocks the rest.** A refused file or message is set aside with its reason, and the migration owner decides later. Eight failures in a row stop the run.
- **Done means nothing is missing.** Before a transfer is called done, the history is read once more, so messages written while it waited or moved come along. What is written after that is fetched with one button.
- **Nothing is sent twice.** Every message is claimed in D1 before it is sent. If an answer gets lost, the Worker looks the message up in ClickUp before trying again.
- **Nothing is moved into a full channel by accident.** A channel that is archived in Slack, or whose ClickUp channel already has messages, is held back by default. The panel shows the number of messages on both sides, with their first and last dates, and an administrator decides. Nobody is asked for a permission before that. Only administrators can put an archived channel on the list.
- **Unused channels stand out.** Before a channel moves, the panel shows when its last five messages were written and by whom, newest first, with apps marked as such. An administrator can leave out what nobody needs any more. The text is never shown.
- **Nobody has to be chased for every channel.** The migration owner can allow channels on behalf of everyone who is connected. Their messages still go out from their own ClickUp accounts, and each of them sees it and can refuse it, before or after.
- **A transfer can start over.** When a channel was deleted in ClickUp, the panel notices and offers to move its whole history once more, one channel or all of them at a time. If the channel is still there, it warns first, because messages would appear twice.
- **A transfer can be cancelled.** Administrators cancel channels, one or several at once, and everyone cancels their own conversations. Messages that have arrived stay in ClickUp. Started again later, the transfer goes on where it stopped.
- **Everything is visible.** The owner sees progress per channel, who still has to act, what needs a decision, messages per hour, an exportable event log and a checklist for closing Slack. No view contains message text.
- **Conversations stay as separate as in Slack.** A private channel moves only if everyone in the ClickUp channel is in the Slack channel. A direct message goes only to the same people. An account from outside the company in a public target stops the transfer until the owner approves it.

Messages appear under each author's own ClickUp account. The first line names the Slack author and time, because ClickUp dates every message at the moment it is created. Messages of people who left, have no ClickUp account or are no longer in the channel are posted by a member who allowed the channel, marked **Slack arşivi** or **Slack archive**. Text is not filtered: keys, passwords and serial numbers arrive exactly as written. Slack is only read, nothing is deleted there.

Not moved: emoji reactions, pins, edit history and Slack system notices. App messages are skipped unless people replied to them or the administrator turns them on.

## Setup in short

The [Turkish guide](docs/KURULUM.md) has every step, including how to run the migration and how to upgrade from 2.x.

1. Create a Worker on the **Workers Paid** plan with [worker.js](worker.js). The Free plan allows 50 subrequests and 50 D1 queries per invocation, which is not enough. Bind a D1 database as **DB** and add the cron trigger `* * * * *`.
2. Create a Slack app for your own workspace and keep it **undistributed**. Slack limits distributed apps without Marketplace approval to one history request per minute. Add the user scopes im:read, im:history, users:read, users:read.email, files:read, channels:read, channels:history, groups:read and groups:history. Group DMs also need mpim:read and mpim:history with **ENABLE_GROUP_DMS=true**. The default, **list**, only lists them.
3. Create a ClickUp OAuth app. Register `APP_ORIGIN/callback/slack` and `APP_ORIGIN/callback/clickup` with the respective provider.
4. Set **APP_ORIGIN**, **SLACK_TEAM_ID**, **CLICKUP_WORKSPACE_ID**, **ALLOWED_EMAIL_DOMAIN**, **MIGRATION_ADMINS**, **MIGRATION_OWNER**, **SLACK_CLIENT_ID** and **CLICKUP_CLIENT_ID** as variables. Set **SLACK_CLIENT_SECRET**, **CLICKUP_CLIENT_SECRET**, **SESSION_SECRET** and **MIGRATION_KEY** as secrets. The last two are independent random values of at least 32 characters. People are matched by their company address. Whoever is registered in Slack with another one can be named in **EMAIL_ALIASES** (`name@mail.example.com=name@example.org`).
5. Try a test channel with two people before any real conversation.

Administrators run channel transfers. The person list, the event log, uncovered channels and undelivered messages are visible to the one person in **MIGRATION_OWNER**, or to the only administrator. With several administrators and no owner, nobody sees them.

### Permissions

A permission lasts seven days from approval. It covers existing messages and those written while it is valid. It can be withdrawn at any time, which takes effect before the next message is sent. Signing out does not end it, and signing in again does not extend it. Permissions given in 2.x keep their original terms and let their author’s messages go up to the approval. They no longer read a channel, because everything written later would be missing without notice. A channel without any other permission waits until one member renews.

Connecting ClickUp asks for two permissions with boxes that are ticked beforehand: the DM permission, and sharing the names of one’s private channels with the migration owner, so that no channel is forgotten. Whoever clears a box connects without that permission. Both can be given or withdrawn later under **Permissions**. Channels are allowed one by one or in a selection, not by signing in.

The migration owner can turn on **Allow on behalf of connected members**, for all channels or for a single one. Authors who hold any permission that is still valid are then not asked again: what they wrote in a channel goes out from their own ClickUp account with the access stored for that permission. It is off by default. No permission gets longer by it, and nobody can be answered for who never connected, because ClickUp only accepts messages from the account that sends them. Everyone finds the channels allowed on their behalf under **Permissions** and can refuse one of them or all. The channels somebody is asked for can be refused there beforehand as well. What a person refused or withdrew is not allowed for them. While it is on, the sign-in page says so. Tell your team before you turn it on, and leave them time to refuse: channels that wait go on within a minute.

The owner can also add private channels nobody has allowed, from the list at the end of **Channels**. Slack only lets members read a private channel, and connecting does not store anyone’s Slack access. While channels are allowed on behalf of connected members, such a channel is read with the access that one of its members gave for another channel or for moving conversations. If there is none, its members find the request under **Overview**, and the permission of one of them is enough.

### Languages

The interface opens in Turkish if the browser is set to Turkish and in English otherwise. Everyone can switch in the header, and the choice stays in that browser. **MESSAGE_LANGUAGE** (`tr` or `en`, Turkish by default) sets the language of the line above each moved message. The whole company reads that line, so choose it before the first transfer. The text of the messages is never translated.

### Branding

**COMPANY_NAME**, **COMPANY_LOGO_URL** (an HTTPS image) and **BRAND_COLOR** (six-digit hex) set the appearance. In the header a logo takes the place of the name. Your colour is used for buttons and links. What is still in Slack is shown in Slack’s colours, what has arrived in ClickUp’s, and the line between them stands where the migration stands. Motion follows the system setting and can be stopped at the foot of the page. **Brand and code** in the preview exports a worker.js with your name, colour, message language and an embedded logo of up to 140 KiB. Keep customised builds out of the public repository. None of these settings grant access.

### Limits

Up to 500 MiB per file and 10 files per message, unless your ClickUp plan allows less. Files that cannot move are listed, and the message still arrives. Messages over 39,000 characters are split. Files are not scanned for malware.

## Development

The sources are in [src](src). `npm run build` joins them into **worker.js** and **preview.html** without any packages. `npm test` checks that both files are current, then runs whole transfers and the interface against simulated Slack, ClickUp and D1, with Node.js 24. The tests do not contact real providers.

## References

[Slack rate limits](https://docs.slack.dev/apis/web-api/rate-limits/) · [ClickUp rate limits](https://developer.clickup.com/docs/rate-limits) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) · [Slack token rotation](https://docs.slack.dev/authentication/using-token-rotation/) · [ClickUp OAuth](https://developer.clickup.com/docs/authentication) · [Slack brand assets](https://slack.com/media-kit) · [ClickUp brand assets](https://clickup.com/brand)

Slack and ClickUp marks identify the products involved. Their owners retain their trademarks. No endorsement is implied. The typefaces Funnel Sans and Funnel Display are used under the [SIL Open Font License](src/ui/OFL.txt). Emoji names come from [emoji-datasource](https://github.com/iamcal/emoji-data) by Cal Henderson, MIT License.
