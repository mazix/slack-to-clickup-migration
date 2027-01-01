# Data handling and reporting

Run a separate Worker and D1 database for each organisation. Restrict access to the Worker code, secrets, database, logs and backups to trusted operators. The email domain, the address aliases, workspace IDs, administrators and owner control access. An alias gives a Slack account with another address the company address of its owner, who still has to sign in to the ClickUp account with that address. Display names and logos have no role in authorisation.

## What the service handles

- **Message text and files** pass through the Worker while they are copied. They are never written to D1 or to logs. They are not filtered: credentials that people pasted into Slack arrive in ClickUp as written. Files are not scanned for malware.
- **D1 stores** encrypted credentials, permission and session records, progress per message (Slack timestamp, author ID, state and the reason when something failed), names and email addresses of authors, channel names, delivery receipts, messages per hour and an event log. The names of files that failed in private conversations are not stored. Treat the entire database as sensitive.
- **Credentials** are sealed with AES-GCM and bound to their row. The session cookie is encrypted, HttpOnly and tied to a record that sign-out deletes. When Slack rotates tokens, the cookie holds no Slack token at all.
- **Retention.** Progress details are deleted after 30 quiet days, routine events and hourly counts after 60 days. Credentials are erased when a permission ends or is withdrawn. Receipts and the audit trail stay until you delete the database, because receipts are what prevents duplicates.

## Who sees what

- A person sees their own conversations, permissions and progress. Previews of message text are shown only to someone who can read the same message in Slack.
- Administrators see channel names, progress and the names of authors in channels whose transfer was allowed. For the last five messages of such a channel they also see who wrote them and when, but not what they say, to tell whether it is still in use. Before the first message moves they also see how many messages the ClickUp channel of the same name contains, with the dates of the first and the last one. The Worker counts them with the access of somebody who allowed the channel and keeps only the numbers.
- The migration owner additionally sees the people of the company with their sign-in and permission state, counts of their private conversations without names, the event log, channels nobody allowed yet and the list of undelivered channel messages with links to Slack. Slack decides who can open such a link. The name of a private channel the owner is not in appears there only if a member shares it. The box for that is ticked beforehand when someone connects, can be cleared, and the sharing ends after seven days. An administrator who leaves the ClickUp workspace loses the panel within minutes.
- Messages go out from a person’s own ClickUp account only while a permission of that person is valid. The migration owner can allow channels on behalf of everyone who is connected, and the access stored with any valid permission is then used for what they wrote in channels. This is off by default, only the owner can turn it on, and it is recorded in the event log together with the channels and people it was used for. It never extends a permission and never applies to private conversations. Each person sees it and can refuse it for one channel or for all, before it is turned on or later, and a refusal takes effect before the next message. What such a person wrote moves only if an administrator decides not to wait, and is then posted by another member’s account with the author’s name. Because people agreed to something narrower when they connected, inform them first and leave them time to refuse. Check with whoever is responsible for data protection whether that is enough where your people work.
- A private channel is only read with the Slack access of somebody who is in it. That access is stored with a channel permission or for moving direct messages, never by connecting. While channels are allowed on behalf of connected members, the owner can add a private channel nobody has allowed, and it is then opened with the stored access of a member who shared its name or wrote in it. Slack is asked whether that person is still in the channel. This creates a channel permission in their name that is marked as given by the owner, ends together with the permission its access was taken from, and is closed when they refuse it, when the owner turns the setting off or when the channel is left out or its transfer is cancelled. The person sees it under **Permissions**, and the event log records it. Neither the owner nor any administrator sees messages through it.
- The server never moves a private conversation into a place that includes someone who was not part of it. It compares the members before every run and stops if anyone else is in there.

## When the migration is over

Remove the Slack app and the ClickUp OAuth app, then delete the Worker's secrets. Keep the D1 database until no further run is needed, then delete it. Rotate credentials that were shared in chat.

## Before sharing a build

Only commit the generic Worker, its matching preview and placeholder configuration. Keep custom exports, credentials, database dumps, browser traces and message samples private. Run `npm test` before publishing.

## Reporting a concern

Use private vulnerability reporting on GitHub if available. Otherwise contact the maintainer privately or open a public issue asking for a private contact without describing the sensitive details. Do not include tokens, OAuth redirect URLs containing codes, message content, user lists or screenshots with identifying data. For suspected credential exposure, stop transfers and revoke the affected access with the providers.
