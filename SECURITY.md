# Data handling and reporting

Run a separate Worker and D1 database for each organization. Restrict access to the Worker code, secrets, database, logs and backups to trusted operators. The domain, workspace IDs and administrator list control access. Display names and logos have no role in authorization.

## What the service handles

- OAuth credentials are used to read Slack conversations and write to ClickUp on behalf of authorized users. The Worker processes message bodies and file bytes in transit. Files are not scanned for malware.
- D1 stores encrypted credentials, authorization and session records, job state and delivery receipts. Metadata can include user IDs, email addresses, channel names, participant lists and timestamps. Treat the entire database as sensitive.
- A DM grant covers the author's messages in shared conversations. Channel grants are separate. New grants last seven days from approval and can be revoked independently of sign-out. An in-flight request can complete. Expiration does not delete delivered messages or all tracking metadata.
- Keep the original D1 binding for duplicate detection. Changing the migration key makes stored credentials unreadable. Plan any key change together with reauthorization.

## Before sharing a build

Only commit the generic Worker, its matching offline preview and placeholder configuration. Keep custom exports, credentials, database dumps, browser traces and actual message samples private. Run `npm test` with Node.js 24 before publishing. Use synthetic test users in an isolated workspace to verify sender identity and target membership before transferring sensitive data.

## Reporting a concern

Use private vulnerability reporting on GitHub if available. Otherwise contact the maintainer privately or open a public issue asking for a private contact without describing the sensitive details. Do not include tokens, OAuth redirect URLs containing codes, message content, user lists or screenshots with identifying data. For suspected credential exposure, stop transfers and revoke the affected access with the providers.
