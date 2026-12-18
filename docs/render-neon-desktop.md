# Hosted Cairn in the installed app

Install Cairn and open its desktop shortcut. An installer built with the server
address opens the hosted app in its own window and connects automatically.
Sign in with a Cairn account created on that server. Only the operator needs
Render and Neon accounts; people installing Cairn do not.

The connection is Cairn desktop → HTTPS Render server → Neon Postgres.
Analyses run on a paired computer with R, using the desktop's bundled runner.
Hosting the app does not move R analysis onto Render.

## Provision the server

1. Create Render and Neon accounts on Free, with no payment card. Stop if a
   service requires a card. The checked-in `render.yaml` proposes `cairn-test`
   in Oregon; confirm or change these before deployment. Choose the matching
   AWS US West 2 region for Neon when using Oregon.
2. Create a Neon Postgres 16 project. Disable connection pooling. Use a direct
   host without `-pooler`, and replace the connection string's query with
   exactly `?sslmode=verify-full`.
3. Run `scripts/init-production-database.js` locally with the administrator URL
   and a newly generated `APP_DATABASE_PASSWORD`, setting `APP_DATABASE_USER`
   to `cairn_app`. Then, with the same administrator URL, create each Cairn
   account with
   `scripts/account-admin.js create --email ... --display-name ... --password-stdin`
   (with the `cairn_app` URL it also needs `DATABASE_SCHEMA_MANAGED_EXTERNALLY=true`).
   Enter secrets locally; keep them out of chat, source control and build logs.
   Keep the migration files with LF line endings on every platform: their
   recorded checksums must match the Linux server. The repository enforces this
   through `.gitattributes`. The initializer supports Neon's restricted
   administrator role and refuses a privileged application role.
4. Push the configuration to the deployment repository when ready. Create a
   Render Blueprint from `render.yaml`, allowing access only to the Cairn repo.
   Review that the plan is Free. Supply the `cairn_app` database URL, the exact
   assigned HTTPS origin without a trailing slash, and session secrets in
   Render's private fields. Generate SESSION_SECRET as 32 random bytes in hex
   and SESSION_EPOCH as 16 random bytes in hex; do not use Render's generator.
   If the assigned URL is only available after creation, correct FRONTEND_ORIGIN
   before testing sign-in. Schema initialization must finish before startup.
5. Verify `/livez`, sign-in, and the public `/api/service/compatibility` endpoint.
   The server should report runner compute mode. Pair the desktop computer and
   complete a small analysis before calling the deployment ready.

## Build the server-connected installer

Set the repository Actions **variable** `CAIRN_DESKTOP_URL` to the exact live
Render HTTPS address. It is a public address, not a secret. Run the **Desktop
installers** workflow. It checks the local app first, then packages installers
with this address. The hosted installer still needs a fresh-profile launch
check against the live server. Certification's Windows build also reads this
variable. Without it, installers open the normal connection setup screen.

For a Windows build in a local checkout, after installing dependencies:

```powershell
$env:CAIRN_DESKTOP_URL = Read-Host 'Exact HTTPS address assigned by Render'
npm run desktop:dist:unsigned
```

The installer is written to `release/desktop`. The address is embedded in its
metadata, so users do not need environment variables or Node.js to connect.
Never embed a Neon URL or a session secret. Rebuild the installer if the server
address changes. Existing installations can also enter the address through
**Change server**.

## Testing limits

Render Free may sleep when idle, making the next connection slow. The desktop
allows up to two minutes for a Render address to wake before reporting a timeout.
Its disk is ephemeral: keep datasets and analysis versions on the paired computer and back
them up there. Shared versions copied onto the server can disappear on restart.
The computer must stay online to run its analyses. Review current provider
quotas in their dashboards before inviting collaborators.
