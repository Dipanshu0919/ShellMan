# Mail (self-hosted email)

The Mail app turns a VPS into a mail server and gives you web mail in ShellMan. Nothing depends on Resend, Brevo or any other service.

## What runs where
- On the server: Postfix (SMTP), Dovecot (IMAP and storage), OpenDKIM (signing). About 60 to 100 MB of RAM idle.
- In ShellMan: setup, mailbox management, DNS records, health checks and the web mail screen. ShellMan keeps no mail and no mailbox passwords.
- Web mail reads mail through an IMAP connection tunnelled over SSH to 127.0.0.1:143 with a Dovecot master login that only works from 127.0.0.1. Port 143 is never public. Sending goes through the server's own port 25 over the same tunnel, so DKIM signs it.

## Needs
- Root SSH user, or a user with passwordless sudo. Debian, Ubuntu, or RHEL-like with Dovecot 2.3.
- A host name such as mail.example.com with an A record (DNS only) to the server IP.
- Outbound and inbound port 25 open at the provider. Mail between servers always uses port 25. Ports 587 and 465 are only for mail apps.
- A PTR (reverse DNS) record for the IP set to the host name. Only the VPS provider can set it.

## Steps
1. Mail app > enter host name > Install mail.
2. Domains > Add domain > copy the DNS records (or Add to Cloudflare).
3. Mailboxes > Add mailbox.
4. Health > Run checks. Fix every FIX line.
5. Domains > Get free TLS certificate, so phones and mail apps trust the server.

## Mail apps
IMAP: host name, port 993, SSL/TLS. SMTP: host name, port 587 (STARTTLS) or 465 (SSL/TLS). User name is the full address.

## Files on the server
/etc/postfix/shellman/ (vdomains, vmailbox, valias), /etc/dovecot/shellman-users, /etc/opendkim/, /etc/shellman-mail/, /var/vmail/. The original /etc/dovecot/dovecot.conf is kept as dovecot.conf.shellman-orig.

## Limits
New IPs are often not trusted by Gmail or Outlook at first. Send low volume, keep SPF, DKIM and DMARC valid, and mail usually reaches the inbox within days. No spam filter or antivirus is installed.

## Resource use (read before installing)
ShellMan itself is agentless and keeps nothing running on your server. Mail is the exception. Postfix, Dovecot and OpenDKIM must run all the time to receive mail.

- RAM: idle use is small, about 15 MB measured on a 1 GB server. It grows with mail volume and the number of connected mail apps. Avoid servers with 512 MB or less.
- Disk: mail and attachments are stored under `/var/vmail`.
- The Mail window header shows the live RAM use. **Stop services** frees the memory. **Start services** turns mail on again. While stopped, mail is not received or sent.

## Sending relay (when port 25 is blocked)
Some providers block outbound port 25 (Azure for Students, Oracle, GCP and others). Receiving still works. For sending, open the **Sending** tab.

- **One relay account per domain.** Each mail domain can send through its own provider account (Brevo for one domain, Resend for another, and so on). Click **Set relay** on a domain, or tick several domains to give them the same account. Set **All other domains (default)** to cover any domain without its own relay.
- A domain with no relay and no default sends directly from this server on port 25.
- Pick a provider (Brevo, Resend, SendGrid, Gmail, Mailgun, Amazon SES) or type a custom host, then enter the user name and password or API key. The panel on the right shows where to find each value.
- Postfix hands outgoing mail to the relay on port 587 or 2587 (STARTTLS). Port 465 is not supported. Mail is still signed with your own DKIM key.
- Credentials are stored in `/etc/shellman-mail/relays` and `/etc/postfix/sasl_passwd` (root only, mode 600). They are never sent back to the browser.
- ShellMan installs `libsasl2-modules` (Debian/Ubuntu) or `cyrus-sasl-plain` (RHEL family) if it is missing.
- Verify each sending domain at the account you gave it, and add the provider's SPF include to that domain's SPF record. Gmail is not suitable for custom domains: it rewrites the From address and breaks DKIM.
- A relay set up with the earlier single-relay version is picked up automatically as the default relay.
- Removing a mail domain also removes its relay.

## Webmail
The Mail tab shows a folder list with icons and unread counts, a message list with avatar, sender, subject, a short preview line and a paperclip for mails with attachments, and a reader with the sender, recipients and date.

- **Attachments** appear as cards under the header. Images show a thumbnail. **Preview** opens images, PDF and text files (txt, csv, json, log and similar) in a viewer over the window. Use the arrow keys or the arrow buttons to move between files and Esc to close. Other file types (zip, office files) have **Download** only.
- Previews are served as inline images, PDF or plain text only. HTML and other types are never rendered, so a malicious attachment cannot run script.
- **Compose** has From, To, Cc/Bcc, Subject, attachment chips with remove buttons, and drag and drop of files onto the window.

### Send through another of your servers
If you have a second server with outbound port 25 open, keep everything on this server (mailboxes, webmail, DKIM) and let the second server only deliver outgoing mail. In the **Sending** tab choose **Another one of my servers**, pick the server and a port (default 2587), and save.

- ShellMan connects to the other server over SSH. It first checks that outbound port 25 works there, and stops if it does not.
- It installs Postfix there if missing (set to loopback only, so nothing else opens). Existing Postfix settings are not changed. It adds one relay service between `# BEGIN shellman-relay` and `# END shellman-relay` in `master.cf`.
- That service needs TLS and accepts mail only from this server's public IP (`/etc/postfix/shellman-relay-clients`). It uses a self-signed certificate in `/etc/shellman-relay/`. ufw is opened for this IP when active.
- Open the TCP port in the other server's cloud firewall or security group for this server's IP. ShellMan reports if the port is not reachable.
- Mail is signed here, so DKIM stays valid. SPF must list the relay server IP: the DNS records list adds `ip4:` for it, and Health flags an SPF that lacks it.
- The relay server's IP reputation decides delivery. Set its reverse DNS (PTR). The Health tab has a group for it: Postfix running, port 25 out, PTR and blocklists.
- Removing the route here leaves the relay service on the other server. It stays closed to every IP except those listed in the clients file.

## Health tab
Checks are grouped. **This server** covers services, ports and the mail host A record. Each mail domain has its own group: its sending route (relay reachable, or port 25 out for direct sending) and its MX, SPF, DKIM and DMARC records. For a domain that sends through a relay, a missing SPF or DKIM record shows as CHECK, not FIX. **Server IP reputation** (reverse DNS and blocklists) appears only when at least one domain sends directly.


## Send from code

SMTP is the only way in. No separate API. Any program logs in to the mail server like a phone mail app does.

Open Mail > "Send from code". Pick a mailbox. Snippets fill in with your host and address.

Languages: curl, Python, Node.js, PHP, Go, Ruby, Java, C#/.NET, Rust, Perl, C/C++, Dart/Flutter, PowerShell, shell + cron (msmtp), swaks. Frameworks: Spring Boot, Django, Laravel, Rails, WordPress.

| Setting | Value |
| --- | --- |
| Server | your mail host (for example `mail.example.com`) |
| Port | 587 with STARTTLS (465 with SSL/TLS also works) |
| User name | the full mailbox address |
| Password | the mailbox password |
| From | the same mailbox address |

Notes:
- Open TCP 587 (and 465) in the cloud firewall when the code runs on another machine.
- Code on the same server can use `127.0.0.1`.
- While the server uses the self-signed certificate, tick the checkbox so examples skip the certificate check. Untick it after a real certificate is issued.
- Send a test mail to yourself first and check the spam folder. New IPs need warm-up.

## Formatting in webmail

The compose window has bold, italic, underline, lists, quote, link and clear. Mail with formatting goes out as HTML plus a plain-text copy. Mail without formatting stays plain text. Pasted text is inserted as plain text.
