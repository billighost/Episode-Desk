# Support

Need help with Episode Desk? Here is where to look and what to include if you ask.

## 1. Check the docs

- [README.md](README.md) — what the app does, downloads, quick start, shortcuts, CLI
- [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) — common fixes for the web app, Firn Theater, desktop app and CI
- [docs/DESKTOP.md](docs/DESKTOP.md) — desktop install/update/window/menu details and unsigned-build notes
- [docs/CONFIGURATION.md](docs/CONFIGURATION.md) — logs, state files, ports and environment variables
- [docs/TESTING.md](docs/TESTING.md) — running the checks locally
- [docs/RELEASING.md](docs/RELEASING.md) — building and publishing releases

## 2. Open an issue

Use GitHub Issues with the matching template:

- **Bug report** — something is broken or behaves unexpectedly.
- **Feature request** — an idea or enhancement.

Please include:

- **Version** — desktop app (About dialog / release tag) or web app (`package.json` version / `git rev-parse --short HEAD`).
- **Where** — desktop app (OS + version) or web app (`npm start` in a browser; which browser).
- **Steps to reproduce** and what you expected vs. what happened.
- **Logs** — for the desktop app, `desktop.log` and `engine.log` from the app log folder (paths in [docs/CONFIGURATION.md](docs/CONFIGURATION.md#logs)); for the web app, the terminal output around the problem.
- Screenshots or a short screen recording for UI issues.
- Browser/FFmpeg details when the issue is about downloads, muxing or theater playback.

**Redact before posting:** personal file paths/usernames, tokens, cookies, `.env` values, signing keys and anything from your account on third-party sites.

## 3. Security issues

Do **not** open a public issue. Follow [SECURITY.md](SECURITY.md) and use GitHub's private vulnerability reporting.

## 4. Scope of support

Episode Desk is a volunteer-maintained personal project. Best-effort support happens through GitHub Issues. We cannot help with:

- Third-party streaming sites being down, changing their markup, or blocking your account.
- Bypassing site access restrictions, DRM, paywalls or regional limits.
- Debugging unrelated browser profiles/extensions — try a fresh profile or `BRAVE_PATH` when isolating browser issues.

## 5. Conduct

All project spaces follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
