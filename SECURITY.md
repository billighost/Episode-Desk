# Security policy

Episode Desk runs locally on your computer and, when Firn Theater is enabled, on your local network. We take security reports seriously and appreciate responsible disclosure.

## Supported versions

| Version | Supported |
|---|---|
| `main` (web app and desktop, latest release line, currently 3.1.x) | ✅ |
| Older desktop releases / old commits | ❌ — update to the latest release |

The latest installers are on [GitHub Releases](https://github.com/billighost/Episode-Desk/releases/latest). Desktop apps auto-update from signed GitHub release artifacts.

## Reporting a vulnerability

**Please do not open a public issue, discussion or pull request for a security problem.**

- Use GitHub's private vulnerability reporting: **[Report a vulnerability](https://github.com/billighost/Episode-Desk/security/advisories/new)** (repository **Security** tab → **Report a vulnerability**). This keeps the report visible only to the maintainer until a fix is ready.
- If private reporting is unavailable for your account, open a minimal public issue saying only that you have a security report and would like a private channel — include **no** vulnerability details there.

Helpful information to include:

- Affected area/version (web app, desktop app, specific release/tag, OS).
- Clear reproduction steps or a proof of concept.
- Impact you believe it has (for example: local file access outside allowed theater roots, auth bypass in Firn Theater, token/URL leak to a remote site, updater signature bypass, IPC command abuse).
- Any suggested fix or mitigation.
- Whether you plan to publish a write-up and a preferred timeline for disclosure.

Please **redact** secrets, tokens, cookies, passwords, personal paths and usernames from logs, screenshots and command output.

## What to expect

- Acknowledgement of the report as soon as possible (this is a volunteer-maintained project, so please allow a few days).
- An assessment of severity and affected versions, and a plan for a fix and release.
- Credit in the advisory/release notes if you would like it.
- Please give the maintainer a reasonable window to release a fix before public disclosure.

## Scope

**In scope** (examples):

- **Desktop shell / IPC** — the Tauri capability boundary (`desktop/src-tauri/capabilities/`), the custom `desktop_action` / `desktop_set_theme` commands, CSP in `desktop/src-tauri/tauri.conf.json` and the engine's response headers, navigation handling, spoofed engine attachment.
- **Engine control endpoints** — `/api/shutdown` token/Origin checks, parent watchdog, store lock, local server binding.
- **Updater** — signature verification (minisign), manifest/URL handling, artifact checks, download timeouts.
- **Firn Theater** — PIN auth, session cookies, login lockout, CSRF protections, path containment (including symlinks/junctions), ZIP paths, streaming/transcode command handling, info leaks over LAN.
- **Engine HTTP API** — Origin checks on mutating routes, path traversal in library/media/static serving, SSRF in catalog/proxy routes, command injection in FFmpeg/folder picker handling.
- **Secrets/CI** — accidental credential exposure in the repo, workflows, logs or release artifacts.

**Out of scope** (not security bugs for this project):

- The unsigned-build warnings (SmartScreen / Gatekeeper) — documented, intentional until certificates are added.
- Issues in the third-party sites Episode Desk automates (AnimePahe, VideoDownloader, Kwik, etc.) or in the user's browser profile; use of the automation against sites you are not entitled to access is your responsibility.
- Attacks that require an attacker to already control your OS user account, local machine or browser profile (they already have your files).
- Missing hardening headers/features with no demonstrated impact, automated scanner output without a concrete exploit, or social engineering.
- Denial of service against your own local desk server caused by your own local processes.

## Safe harbour

Good-faith research that follows this policy — testing only against your own installation/devices, not accessing other people's data, not degrading the service for others, and not targeting GitHub or third-party infrastructure — will not be met with legal action from the maintainer. If you are unsure whether something is in scope, ask privately first.

## Known operational notes

- The desk binds `127.0.0.1` only; do not expose it to untrusted networks.
- Firn Theater is off by default and must be enabled in Settings; while enabled it listens on your LAN and requires the PIN to sign in.
- The desktop app's webview only loads the local engine origin (`http://127.0.0.1:<port>`); its capability allows IPC only from loopback origins.
