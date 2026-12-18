# Install Cairn

The desktop app includes its own server and PostgreSQL. You can use it without
installing Docker or Node.js. Local analysis uses a separate installation of R.

## Choose the download

Open a successful [Desktop installers build](https://github.com/IsaacJYPan/scrna-seq/actions/workflows/desktop-installers.yml).
Sign in to GitHub to download the artifact for your computer and unzip it.
These test builds expire after one day. Each archive includes a SHA-256
checksum. Only open builds from a commit you trust.

| Computer | Artifact name starts with | Installer |
| --- | --- | --- |
| Windows 64-bit Intel or AMD | Cairn-Windows-x64 | .exe |
| Mac with Apple silicon | Cairn-macOS-arm64 | arm64.dmg |
| Mac with an Intel processor | Cairn-macOS-x64 | x64.dmg |

On a Mac, **Apple menu → About This Mac** shows the chip or processor.
The Windows installer has no publisher certificate. Mac builds use a local
ad-hoc signature with no Apple Developer ID or notarization. A matching
checksum checks file integrity but cannot establish publisher identity.

- **Windows** — Open the installer, choose a folder and launch Cairn. If
  SmartScreen warns about an unknown publisher, verify the source before
  choosing **More info → Run anyway** if available.
- **Mac** — Open the disk image, drag Cairn to Applications, eject the disk
  image and open Cairn from Applications. If macOS blocks it because the
  developer is unidentified, verify the source before using **System Settings
  → Privacy & Security → Open Anyway** for Cairn.

If your institution blocks unverified applications, contact its IT team.
Keep system protections enabled.

## Choose where your projects live

An installer configured for your lab's hosted server opens that server
automatically. Sign in with your Cairn account. Operators can use the
[Render and Neon setup](render-neon-desktop.md) to prepare these installers.

**One computer.** Choose **Use this computer**. If R is missing or out of
date, choose **Download R**, install the current CRAN release for your
computer (R 4.3 or later), then choose **Use this computer** again.
Approve **Install packages** to install the required packages into your
R user library. Keep Cairn open while it finishes. Choose **Sign up** to
create a local account, then **Create project**. The account and projects
belong to this installation. Back up its data folder while Cairn is closed.

You can open projects without local analysis. To finish R setup later, choose
**Cairn → Change server → Use this computer** to check again. Quit and
reopen Cairn after installing R or packages for an already running server.

**Multiple computers or collaborators.** Enter the same lab server address
on each computer and sign in with the same server account. A local account
with the same email is separate. Connecting a server does not migrate local
projects. For SSH access, open **More options → Connection type → SSH
research server**. An SSH connection alone does not create a shared Cairn
service.

To run analyses locally while connected to a lab HTTPS server, use
**Cairn → This computer** and follow the [runner setup](compute-runners.md).
The server tracks projects and runs. A saved version stored only on a runner
needs that runner online. To make the version available elsewhere, use
**Copy to server** while its runner is online, if lab policy allows it.

## Update or remove Cairn

Cairn does not update itself. Connected to a hosted server, the pages come
from that server, so most changes arrive when the server is updated. The app
itself, with its runner and R service, changes only when you install a newer
build.

To update, quit Cairn from its tray or menu bar icon (closing the window can
leave it running analyses), then install the newer build over the old one:
on Windows run the new installer; on a Mac drag the new Cairn to Applications
and replace the old one. Your settings, local projects and this computer's
connection are kept.

To remove Cairn, first turn off **Start when I sign in to this computer** in
**This computer** and quit it. Then uninstall it from **Settings → Apps** on
Windows, or move Cairn from Applications to the Trash on a Mac. Removing the
app keeps its data folder (`%APPDATA%\Cairn` on Windows,
`~/Library/Application Support/Cairn` on a Mac); delete that folder too to
remove local projects and this computer's connection. If it was connected to
a server, also choose **Disconnect** for it on that server's **Compute** page.
