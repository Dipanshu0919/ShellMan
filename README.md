<p align="center">
  <img src="docs/assets/hero.svg" alt="ShellMan: agentless Linux server manager in your browser" width="100%">
</p>

<p align="center">
  <a href="docs/deployment.md"><img src="https://img.shields.io/badge/Agent_on_servers-0_MB-0ea5e9?style=for-the-badge" alt="0 MB agent"></a>
  <a href="docs/deployment.md#option-a-1-command-docker-deployment-recommended"><img src="https://img.shields.io/badge/Docker-ready-2496ed?style=for-the-badge&logo=docker&logoColor=white" alt="Docker ready"></a>
  <a href="docs/deployment.md#option-c-native-python-environment"><img src="https://img.shields.io/badge/Python-3.9+-3776ab?style=for-the-badge&logo=python&logoColor=white" alt="Python 3.9+"></a>
  <a href="docs/features.md#sqlite-layer"><img src="https://img.shields.io/badge/Storage-SQLite-0f766e?style=for-the-badge&logo=sqlite&logoColor=white" alt="SQLite"></a>
  <a href="docs/features.md#pwa"><img src="https://img.shields.io/badge/PWA-installable-8b5cf6?style=for-the-badge" alt="PWA"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=for-the-badge" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#what-is-shellman"><b>Overview</b></a> &nbsp;·&nbsp;
  <a href="#why-shellman"><b>Why ShellMan</b></a> &nbsp;·&nbsp;
  <a href="#screenshots"><b>Screenshots</b></a> &nbsp;·&nbsp;
  <a href="#features-at-a-glance"><b>Features</b></a> &nbsp;·&nbsp;
  <a href="#quick-start"><b>Quick start</b></a> &nbsp;·&nbsp;
  <a href="#documentation"><b>Docs</b></a> &nbsp;·&nbsp;
  <a href="docs/security.md"><b>Security</b></a>
</p>

---

## What is ShellMan?

ShellMan is a **web desktop for managing Linux servers**. You run it on your own laptop, desktop or a private gateway, and it talks to your servers over plain **OpenSSH and SFTP**. Nothing is installed on them: no agent, no daemon, no extra open port. Disconnect and the server is exactly as you left it.

<p align="center">
  <img src="docs/assets/architecture.svg" alt="ShellMan runs on your machine and reaches your servers over SSH on port 22" width="100%">
</p>

<table>
<tr>
<td width="33%" valign="top"><b>0 MB on your servers</b><br><sub>Your VPS keeps 100% of its RAM and CPU for your workloads.</sub></td>
<td width="33%" valign="top"><b>Port 22 only</b><br><sub>If SSH works, ShellMan works. No panel port to expose or scan.</sub></td>
<td width="33%" valign="top"><b>Many servers, one desktop</b><br><sub>Switch between production, staging and home lab from one node picker.</sub></td>
</tr>
</table>


---

## Why ShellMan?

### Tired of Server Panels Eating Up Half Your VPS RAM?

Picture this: You spin up an affordable 1 GB or 2 GB Linux VPS for a project, database, or API service. You want an intuitive dashboard to monitor health, edit configuration files, inspect logs, and upload assets without typing twenty terminal commands for every minor change.

So you install a traditional server manager like cPanel, Plesk, Webmin, Cockpit, or aaPanel, and immediately encounter significant drawbacks:

- **Bloated Daemons Everywhere**: Node.js runtimes, heavy Python processes, background pollers, and custom web servers are installed directly onto your server.
- **400 MB to 800 MB RAM Consumed**: Before you have even deployed your application, half your server memory is consumed just running the management panel.
- **Expanded Attack Surfaces**: You are forced to expose non-standard inbound ports (`8080`, `2087`, `9090`) to the public internet, inviting port scanners and brute-force attempts.
- **Invasive Uninstalls**: Removing traditional panels often leaves behind stray packages, altered firewall rules, and broken system dependencies.

### The Solution: Run It On Your Machine

> **Why should your remote server waste compute running its own management UI when you have a powerful workstation in front of you?**

**ShellMan flips the architecture on its head.**

Instead of installing an invasive panel on remote servers, you run **ShellMan locally on your laptop, desktop, or private gateway**. ShellMan communicates with your Linux servers exclusively over standard, battle-tested **OpenSSH (Port 22) and SFTP**.

- **0 MB Persistent RAM on your servers**: Absolutely nothing is installed on your remote machines.
- **No background daemons**: No persistent monitoring daemons or cron jobs consuming remote CPU cycles.
- **No extra ports required**: If your server accepts standard SSH on port 22, ShellMan works out of the box.
- **Instant multi-node switching**: Manage staging boxes, production clusters, Raspberry Pis, and home labs from a single desktop interface.

Your remote servers dedicate **100% of their compute and memory to your workloads**.

### Traditional panels vs. ShellMan

| Metric / Feature | Traditional Panels (cPanel, Webmin, Cockpit) | ShellMan |
| :--- | :--- | :--- |
| **Agent / Daemon Required on Target** | Yes (Persistent resident daemon) | **None (100% Agentless)** |
| **Managed Server RAM Overhead** | 300 MB - 800 MB | **0 MB (Zero resident footprint)** |
| **Inbound Firewall Ports Needed** | Custom open ports (`8080`, `9090`, etc.) | **Standard OpenSSH (Port 22 only)** |
| **Multi-Node Fleet Control** | Often requires paid multi-server licenses | **Built-in instant node switcher** |
| **File Transfer Experience** | Basic single-file HTML uploaders | **Recursive folder Drag & Drop via SFTP** |
| **Web Server & SSL Automation** | Manual CLI certbot or complex vhost edits | **1-click Reverse Proxy Routing, Certbot SSL automation, & safe syntax validation with auto-rollback** |
| **Custom Automations** | Hardcoded menus or complex plugins | **Extensible Custom Actions with safe POSIX variable injection & 33+ vector SVGs** |
| **Process & Task Management** | Coarse CPU list or heavy background poller | **Agentless POSIX control (SIGTERM, SIGKILL, SIGSTOP, SIGCONT) with RSS & PSS memory metrics** |
| **Terminal Capability** | Simulated web console | **Real interactive PTY with xterm.js (vim, htop, tmux)** |
| **Code Editing** | Plain textarea or basic editor | **Full Monaco Editor (VS Code engine)** |
| **Directory Sync & Backup** | Complex CLI syntax or absent | **Dual-Mode Agentless Rsync (Local &harr; Remote Push/Pull + Server Mirror) with dry-run diffs** |
| **Scheduled Jobs (Cron)** | Raw crontab text editing | **Visual Crontab Manager with human-readable scheduler & 1-click Run Now subshell tester** |
| **Git Deployment** | Manual terminal pulls | **Git Continuous Deployment with live commits log, branch tracking, & automated webhook triggers** |
| **Two-Factor Security** | Often absent or complex addon | **Native TOTP 2FA with pure SVG QR codes & emergency recovery backup codes** |
| **Interface Style** | Tab-heavy static web pages | **Fluid Multi-Window Web Desktop OS & PWA** |
| **Clean Exit** | Leaves packages, scripts, & config cruft | **Disconnect SSH and your server is completely untouched** |

---

## Demo video

<p align="center">
  <a href="docs/media/ShellMan-demo.mp4"><img src="docs/media/ShellMan-demo-poster.jpg" alt="Watch the ShellMan demo video" width="100%"></a>
  <br><sub><b>Click to watch</b> (4.5 min, 1080p): file manager, code workspace, terminal, Docker, databases, services, logs, Nginx, Cloudflare, file sync, Git deployment, fleet, customization and 2FA.</sub>
</p>


---

## Screenshots

<p align="center">
  <a href="docs/screenshots/desktop-overview.png"><img src="docs/screenshots/desktop-overview.png" alt="ShellMan desktop with widgets, dock and node switcher" width="100%"></a>
  <br><sub>The desktop: icons, live widgets, dock, node switcher and the light and dark toggle.</sub>
</p>

<table>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/file-manager-sftp.png"><img src="docs/screenshots/file-manager-sftp.png" alt="SFTP file manager"></a><br><b>SFTP file manager</b><br><sub>Per-type icons, bulk actions, custom actions panel. <a href="docs/features.md#file-manager">Details</a></sub></td>
<td width="50%" valign="top"><a href="docs/screenshots/code-workspace.png"><img src="docs/screenshots/code-workspace.png" alt="Code workspace"></a><br><b>Code workspace</b><br><sub>Monaco editor, tree explorer and PTY terminal. <a href="docs/features.md#code-workspace">Details</a></sub></td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/docker-containers.png"><img src="docs/screenshots/docker-containers.png" alt="Docker manager"></a><br><b>Docker manager</b><br><sub>Containers, images, logs and one-click controls. <a href="docs/features.md#docker">Details</a></sub></td>
<td width="50%" valign="top"><a href="docs/screenshots/nginx-manager.png"><img src="docs/screenshots/nginx-manager.png" alt="Nginx manager"></a><br><b>Nginx manager</b><br><sub>Virtual hosts, reverse proxy routes and Certbot SSL. <a href="docs/features.md#nginx">Details</a></sub></td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/cloudflare-dns.png"><img src="docs/screenshots/cloudflare-dns.png" alt="Cloudflare DNS"></a><br><b>Cloudflare DNS</b><br><sub>DNS records and cache purge from the desktop. <a href="docs/features.md#cloudflare">Details</a></sub></td>
<td width="50%" valign="top"><a href="docs/screenshots/database-explorer.png"><img src="docs/screenshots/database-explorer.png" alt="Database explorer"></a><br><b>Database explorer</b><br><sub>Browse tables, run read-only SQL, export and back up. <a href="docs/features.md#databases">Details</a></sub></td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/media-player.png"><img src="docs/screenshots/media-player.png" alt="Media player"></a><br><b>Media player</b><br><sub>Stream remote video, audio and images without downloading. <a href="docs/features.md#media">Details</a></sub></td>
<td width="50%" valign="top"><a href="docs/screenshots/git-deployment.png"><img src="docs/screenshots/git-deployment.png" alt="Git deployment"></a><br><b>Git deployment</b><br><sub>Webhook deploys with post-deploy hooks. <a href="docs/features.md#git-deploy">Details</a></sub></td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/mail-webmail.png"><img src="docs/screenshots/mail-webmail.png" alt="Self-hosted mail"></a><br><b>Self-hosted mail</b><br><sub>Webmail on your own Postfix and Dovecot, with attachments and folders. <a href="docs/mail.md">Details</a></sub></td>
<td width="50%" valign="top"><a href="docs/screenshots/jobs-history.png"><img src="docs/screenshots/jobs-history.png" alt="Jobs and config history"></a><br><b>Jobs and config history</b><br><sub>Track transfers and deploys, and restore saved config versions. <a href="docs/features.md#jobs-and-configuration-history">Details</a></sub></td>
</tr>
</table>

<details>
<summary><b>More screenshots</b></summary>

<table>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/file-sync.png"><img src="docs/screenshots/file-sync.png" alt="File sync"></a><br><b>File sync</b><br><sub>Agentless rsync between folders and servers. <a href="docs/features.md#file-sync">Details</a></sub></td>
<td width="50%" valign="top"><a href="docs/screenshots/services-systemd.png"><img src="docs/screenshots/services-systemd.png" alt="System services"></a><br><b>System services</b><br><sub>systemd control with live status. <a href="docs/features.md#services-logs">Details</a></sub></td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/system-logs.png"><img src="docs/screenshots/system-logs.png" alt="Log viewer"></a><br><b>Log viewer</b><br><sub>Live journalctl with filters. <a href="docs/features.md#services-logs">Details</a></sub></td>
<td width="50%" valign="top"><a href="docs/screenshots/ssh-diagnostics.png"><img src="docs/screenshots/ssh-diagnostics.png" alt="SSH diagnostics"></a><br><b>SSH diagnostics</b><br><sub>Latency, throughput, ciphers and host key identity. <a href="docs/features.md#ssh-diagnostics">Details</a></sub></td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/terminal-window.png"><img src="docs/screenshots/terminal-window.png" alt="SSH terminal"></a><br><b>SSH terminal</b><br><sub>Full PTY with xterm.js. <a href="docs/features.md#terminal">Details</a></sub></td>
<td width="50%" valign="top"><a href="docs/screenshots/custom-actions.png"><img src="docs/screenshots/custom-actions.png" alt="Custom actions"></a><br><b>Custom actions</b><br><sub>Send files from one server to another with one click. <a href="docs/features.md#file-manager">Details</a></sub></td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/file-compress.png"><img src="docs/screenshots/file-compress.png" alt="Compress dialog"></a><br><b>Compress dialog</b><br><sub>Choose contents, honor .gitignore, quick excludes. <a href="docs/features.md#file-manager">Details</a></sub></td>
<td width="50%" valign="top"><a href="docs/screenshots/fleet-light.png"><img src="docs/screenshots/fleet-light.png" alt="Fleet and History (light mode)"></a><br><b>Fleet and History (light mode)</b><br><sub>All servers at a glance, with CPU, RAM and disk alerts. <a href="docs/features.md#fleet">Details</a></sub></td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/overview-light.png"><img src="docs/screenshots/overview-light.png" alt="System Overview (light mode)"></a><br><b>System Overview (light mode)</b><br><sub>Flat light theme with its own wallpaper. <a href="docs/features.md#theme">Details</a></sub></td>
<td width="50%" valign="top"><a href="docs/screenshots/settings-appearance.png"><img src="docs/screenshots/settings-appearance.png" alt="Appearance"></a><br><b>Appearance</b><br><sub>Wallpapers per theme, presets, uploads and live wallpapers. <a href="docs/features.md#wallpapers">Details</a></sub></td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/health-alerts.png"><img src="docs/screenshots/health-alerts.png" alt="Health alerts"></a><br><b>Health alerts</b><br><sub>Rules, notification channels and desktop toasts. <a href="docs/features.md#health-alerts">Details</a></sub></td>
<td width="50%" valign="top"><a href="docs/screenshots/audit-log.png"><img src="docs/screenshots/audit-log.png" alt="Audit log"></a><br><b>Audit log</b><br><sub>Searchable record of every change. <a href="docs/features.md#audit-log">Details</a></sub></td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/admin-security.png"><img src="docs/screenshots/admin-security.png" alt="Account security"></a><br><b>Account security</b><br><sub>Password, 2FA and signed-in devices. <a href="docs/features.md#two-factor">Details</a></sub></td>
<td width="50%" valign="top"><a href="docs/screenshots/settings-node-management.png"><img src="docs/screenshots/settings-node-management.png" alt="Server nodes"></a><br><b>Server nodes</b><br><sub>SSH credentials, keys and Codespaces. <a href="docs/features.md#desktop">Details</a></sub></td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/backup-export.png"><img src="docs/screenshots/backup-export.png" alt="Backup and export"></a><br><b>Backup and export</b><br><sub>Encrypted configuration export and restore. <a href="docs/features.md#backup">Details</a></sub></td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/mail-domains.png"><img src="docs/screenshots/mail-domains.png" alt="Mail domains"></a><br><b>Mail domains</b><br><sub>DKIM, SPF, MX and DMARC records with one-click Cloudflare apply. <a href="docs/mail.md">Details</a></sub></td>
<td width="50%" valign="top"><a href="docs/screenshots/mail-mailboxes.png"><img src="docs/screenshots/mail-mailboxes.png" alt="Mailboxes and aliases"></a><br><b>Mailboxes and aliases</b><br><sub>Create mailboxes, aliases and forwarders. <a href="docs/mail.md">Details</a></sub></td>
</tr>
</table>

</details>

---

## Features at a glance

**[Self-hosted mail](docs/mail.md)** runs Postfix, Dovecot and OpenDKIM on your VPS and gives you webmail, mailboxes, aliases and per-domain sending relays in ShellMan. Under **Mail → Domains → Change hostname**, rename the mail endpoint on the same VPS without migrating mail or resetting any accounts. Prepare TLS for both names and keep the old DNS record so existing clients can still connect. Use **Force change hostname** if you no longer control the old DNS. ShellMan prepares TLS for the new name and shows a DNS checklist for each connected domain. In **Mail → Health**, select a domain to check its DNS, sending route and server. The Mail window remembers the selected domain and each domain’s last results as you switch tabs. Choose **Mail ports → Run checks** to test incoming TCP connections from ShellMan on 25, 465, 587 and 993 and outgoing connections from the VPS on 25, 465 and 587. Each result appears as its probe finishes. Use **Mail → Delivery** to trace Postfix delivery attempts in current and retained rotated logs by recipient or queue ID, with failure reasons and matching log lines. Use **Queue & Logs → Copy log** to copy the displayed mail log. From **Mail**, export a mailbox to ZIP or import a ShellMan ZIP into an existing mailbox. Import individual .eml files into the selected folder.

Each feature name links to its full description in [docs/features.md](docs/features.md).

### <img src="docs/assets/icons/desktop.svg" width="22" height="22" alt=""> Workspace

| | Feature | What it gives you |
| :---: | :--- | :--- |
| <img src="docs/assets/icons/desktop.svg" width="22" height="22" alt=""> | **[Multi-window desktop](docs/features.md#desktop)** | Move, resize, snap and minimize windows to a dock, like a real OS. Switch servers from one node picker. Hover a running app in the dock for a thumbnail of each window, or click a multi-window app to choose a window. |
| <img src="docs/assets/icons/terminal.svg" width="22" height="22" alt=""> | **[SSH terminal](docs/features.md#terminal)** | A real PTY over WebSockets with xterm.js, so vim, htop and tmux just work. Curated color themes. |
| <img src="docs/assets/icons/folder.svg" width="22" height="22" alt=""> | **[SFTP file manager](docs/features.md#file-manager)** | Drag whole folders in, per-type file icons, compress with exclude rules, and reusable custom actions. Ctrl+F focuses the folder filter, Ctrl+A selects the visible items, and Shift+click selects a range in either direction. Esc clears the selection. Preview images and PDFs in place. Favorites and the last directory follow your account per server through SQLite. Custom actions are also stored in SQLite. Folder navigation shows a skeleton until the destination loads. Uploads show live bytes and VPS write status. Folder listings and file details use up to two concurrent read channels per server, and metrics share one separate sample so these reads can continue during SSH writes and maintenance. |
| <img src="docs/assets/icons/code.svg" width="22" height="22" alt=""> | **[Code workspace](docs/features.md#code-workspace)** | Monaco (the VS Code editor) with tabs, a file tree with per-type icons, search, image tabs, theme-aware Markdown preview with embedded HTML, and a built-in terminal. |
| <img src="docs/assets/icons/video.svg" width="22" height="22" alt=""> | **[Media Player](docs/features.md#media)** | Play audio and video from your servers with seeking, and view images of any type, including TIFF and HEIC. Images also open as tabs in the Code Workspace. |
| <img src="docs/assets/icons/layout.svg" width="22" height="22" alt=""> | **[Virtual desktops](docs/features.md#workspaces)** | Up to 6 workspaces with their own windows. Switch with <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>←/→</kbd>, with an optional 3D cube or slide. |
| <img src="docs/assets/icons/globe.svg" width="22" height="22" alt=""> | **[Tailscale servers](docs/features.md#tailscale)** | Add home servers and Pis on your tailnet with no open ports. Pick a device from the list. |
| <img src="docs/assets/icons/globe.svg" width="22" height="22" alt=""> | **[Server to server transfer](docs/features.md)** | Send files and folders from one server to another with up to 16 parallel connections. |
| <img src="docs/assets/icons/activity.svg" width="22" height="22" alt=""> | **[Task manager](docs/features.md#task-manager)** | List processes and send SIGTERM, SIGKILL, SIGSTOP or SIGCONT, with RSS and PSS memory. |
| <img src="docs/assets/icons/logs.svg" width="22" height="22" alt=""> | **[Services and logs](docs/features.md#services-logs)** | Control systemd units, view cgroup RAM usage, create and validate service files, and stream journalctl live. |
| <img src="docs/assets/icons/cpu.svg" width="22" height="22" alt=""> | **[Live telemetry](docs/features.md#telemetry)** | CPU, memory, disk, load and network widgets that follow the active server. |
| <img src="docs/assets/icons/wifi.svg" width="22" height="22" alt=""> | **[Netstat](docs/features.md#netstat)** | Live sockets plus a leaderboard of the noisiest remote IPs, with one-click ban. |


Docker, Firewall, Mail, Cron, web server, database inspection, service, process and system log reads use two separate SSH status slots per VPS. File Manager queues compression and extraction in the background, one archive job per VPS. File Manager shows archive progress locally and keeps the compression dialog open. Closing File Manager or the browser leaves accepted jobs running. Jobs shows processed bytes out of the total and a percentage when the input size is known. GNU TAR compression measures the archive input before writing it, and TAR extraction with Python 3 tracks bytes read out of the archive’s file size.

**Jobs & Config History** shows queued and active work and the latest 200 finished jobs per VPS. Filter jobs, cancel archive jobs, open their destinations, and remove or clear finished history. The configuration editor stacks its fields in narrow windows. Find saved versions by file, compare added and removed lines against the live configuration, and restore a version after reviewing the changes. Supports Nginx, Apache and local systemd unit files. Both compression and extraction use reduced CPU priority and idle I/O scheduling when available. See [Jobs and configuration history](docs/features.md#jobs-and-configuration-history).

### <img src="docs/assets/icons/globe.svg" width="22" height="22" alt=""> Web servers and domains

| | Feature | What it gives you |
| :---: | :--- | :--- |
| <img src="docs/assets/icons/globe.svg" width="22" height="22" alt=""> | **[Nginx manager](docs/features.md#nginx)** | Virtual hosts, reverse proxies and Certbot SSL. Every save runs <code>nginx -t</code> and rolls back on failure. |
| <img src="docs/assets/icons/server.svg" width="22" height="22" alt=""> | **[Apache manager](docs/features.md#apache)** | Debian, RHEL and cPanel layouts: sites, config files, modules, logs and SSL. |
| <img src="docs/assets/icons/cloud.svg" width="22" height="22" alt=""> | **[Cloudflare](docs/features.md#cloudflare)** | Zones, DNS records and 15-year Origin CA certificates from one dashboard. |

### <img src="docs/assets/icons/database.svg" width="22" height="22" alt=""> Data and deployment

| | Feature | What it gives you |
| :---: | :--- | :--- |
| <img src="docs/assets/icons/database.svg" width="22" height="22" alt=""> | **[Database explorer](docs/features.md#databases)** | SQLite files, MySQL, MariaDB and PostgreSQL viewers with a query console and backups. |
| <img src="docs/assets/icons/box.svg" width="22" height="22" alt=""> | **[Docker](docs/features.md#docker)** | Containers, live logs and Compose up, down and restart. |
| <img src="docs/assets/icons/sync.svg" width="22" height="22" alt=""> | **[File sync](docs/features.md#file-sync)** | Agentless rsync over SSH: push, pull or mirror, with dry-run previews. |
| <img src="docs/assets/icons/clock.svg" width="22" height="22" alt=""> | **[Cron manager](docs/features.md#cron)** | Visual crontab with plain-English schedules and a Run Now tester. |
| <img src="docs/assets/icons/git.svg" width="22" height="22" alt=""> | **[Git deployment](docs/features.md#git-deploy)** | Pull on demand or on push through webhooks, then run post-deploy commands. |
| <img src="docs/assets/icons/layers.svg" width="22" height="22" alt=""> | **[Fleet and history](docs/features.md#fleet)** | One page for every server, with CPU, memory and disk history up to 30 days. |

### <img src="docs/assets/icons/shield.svg" width="22" height="22" alt=""> Security and operations

| | Feature | What it gives you |
| :---: | :--- | :--- |
| <img src="docs/assets/icons/shield.svg" width="22" height="22" alt=""> | **[Firewall](docs/features.md#firewall)** | UFW rules and Fail2Ban jails, with one-click ban from the netstat view. |
| <img src="docs/assets/icons/link.svg" width="22" height="22" alt=""> | **[SSH diagnostics](docs/features.md#ssh-diagnostics)** | Latency, cipher, key exchange and host key details for each connection. |
| <img src="docs/assets/icons/lock.svg" width="22" height="22" alt=""> | **[Two-factor sign-in](docs/features.md#two-factor)** | TOTP with a vector QR code and single-use recovery codes. |
| <img src="docs/assets/icons/clipboard.svg" width="22" height="22" alt=""> | **[Audit log](docs/features.md#audit-log)** | Who signed in, changed settings, deleted files or ran a command, with CSV export. |
| <img src="docs/assets/icons/bell.svg" width="22" height="22" alt=""> | **[Health alerts](docs/features.md#health-alerts)** | CPU, memory, disk and outage rules, sent to the desktop and to your channels. |
| <img src="docs/assets/icons/users.svg" width="22" height="22" alt=""> | **[Viewer accounts](docs/features.md#viewer-accounts)** | Read-only users for teammates. New features are closed to them by default. |
| <img src="docs/assets/icons/video.svg" width="22" height="22" alt=""> | **[Terminal recording](docs/features.md#recordings)** | Typed commands are logged per session. Output and passwords are never stored. |
| <img src="docs/assets/icons/archive.svg" width="22" height="22" alt=""> | **[Encrypted backup](docs/features.md#encrypted-backup)** | One passphrase-encrypted file with servers, actions, rules and preferences. |

### <img src="docs/assets/icons/sun.svg" width="22" height="22" alt=""> Look and feel

| | Feature | What it gives you |
| :---: | :--- | :--- |
| <img src="docs/assets/icons/sun.svg" width="22" height="22" alt=""> | **[Light and dark](docs/features.md#theme)** | A flat, quiet light theme and the original dark one, switched with an animated toggle. |
| <img src="docs/assets/icons/image.svg" width="22" height="22" alt=""> | **[Wallpapers](docs/features.md#wallpapers)** | Up to 10 presets. Upload images, GIFs or videos and give dark and light mode their own. |
| <img src="docs/assets/icons/globe.svg" width="22" height="22" alt=""> | **[Live effects](docs/features.md#effects)** | Living wallpaper shader, windows that materialize, a 3D fleet constellation, a process universe and file-manager beams. Each is a switch in Settings. |
| <img src="docs/assets/icons/type.svg" width="22" height="22" alt=""> | **[Fonts and look](docs/features.md#fonts)** | Pick fonts, font scale, icon size and corner roundness. |
| <img src="docs/assets/icons/phone.svg" width="22" height="22" alt=""> | **[Installable app](docs/features.md#pwa)** | Install it as a PWA and use it without browser chrome. |
| <img src="docs/assets/icons/layout.svg" width="22" height="22" alt=""> | **[Widgets and layout](docs/features.md#widgets)** | Clock and resource widgets, dock customizer, ultrawide to phone layouts. |

---

## Quick start

**Docker** (recommended). Keys, server credentials and the SQLite database persist in the `shellman_data` volume:

```bash
docker run -d \
  -p 127.0.0.1:9874:9874 \
  -v shellman_data:/app/instance \
  --name shellman \
  --restart unless-stopped \
  dipanshu0919/shellman
```

**Python** (3.9+, with `openssh-client` and `rsync` installed):

```bash
git clone https://github.com/Dipanshu0919/ShellMan.git
cd ShellMan
python3 -m venv venv && source venv/bin/activate
pip install -r requirements.txt
python3 app.py
```

Open **http://127.0.0.1:9874**. On the first visit a **setup wizard** asks you to create the administrator account. ShellMan ships with **no default password**.

More options (Docker Compose, a public demo instance, first-run setup token) are in the [deployment guide](docs/deployment.md).

---

## Security in short

- **Nothing on the target.** No agent or listener means no extra attack surface on your servers.
- **Secrets are encrypted.** Server passwords, keys and API tokens are stored with Fernet; backups can be passphrase-encrypted.
- **Sign-in hardening.** TOTP 2FA with replay protection, brute-force lockout, same-site request checks and SSH host key pinning. Sign-in ends when you close the browser.
- **Least privilege.** Read-only viewer accounts, closed to new features by default, plus an audit log of every change.
- **Local by default.** `docker-compose.yml` publishes only on `127.0.0.1`. Put a TLS reverse proxy in front to expose ShellMan.

The complete list is in [docs/security.md](docs/security.md).

---

## Documentation

| Guide | What is in it |
| :--- | :--- |
| [Features](docs/features.md) | Every feature in detail: 42 sections from the desktop to Tailscale servers. |
| [Deployment](docs/deployment.md) | Docker, Docker Compose, native Python, first-run setup and a public demo. |
| [Cloudflare guide](docs/cloudflare.md) | Create a scoped API token, add domains, issue Origin CA certificates. |
| [Security](docs/security.md) | The full security architecture. |
| [Keyboard shortcuts](docs/shortcuts.md) | Desktop, file manager, editor, media player and image viewer shortcuts. |
| [Why ShellMan](docs/why-shellman.md) | Standalone copy of the story and comparison (also in the README above). |

**Built with** Flask, Paramiko (SSH and SFTP), xterm.js, Monaco and Python's built-in `sqlite3`.

---

## License

ShellMan is released under the [MIT License](LICENSE). Use it, change it and deploy it for personal projects, team infrastructure or fleets.
