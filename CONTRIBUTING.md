# Contributing to Episode Desk

Thanks for taking a look! Episode Desk is a personal project that is developed in the open; thoughtful issues and pull requests are welcome. Please read this short guide and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) first.

> **Security issues:** do **not** open a public issue. Follow [SECURITY.md](SECURITY.md) instead.

## Ways to contribute

- **Bug reports** — use the [bug report template](.github/ISSUE_TEMPLATE/bug_report.yml) and include reproduction steps, your OS/app version, and relevant logs (redact personal paths and never paste cookies, tokens or keys).
- **Feature requests** — open a [feature request](.github/ISSUE_TEMPLATE/feature_request.yml) describing the problem you want solved before writing a large patch, so we can agree on the approach.
- **Documentation** — fixes to the README, `docs/`, or troubleshooting entries are very welcome.
- **Code** — small, focused pull requests with tests and a clear description.

## Development setup

You need **Node.js 22.12+** (24 recommended). For the desktop app you also need **Rust stable** and the Tauri prerequisites for your OS.

```sh
git clone https://github.com/billighost/Episode-Desk.git
cd Episode-Desk
npm ci
npm start          # web app on http://127.0.0.1:4317
```

Full details (Linux apt packages, desktop dev loop, code map, environment variables) are in **[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)** and **[docs/CONFIGURATION.md](docs/CONFIGURATION.md)**.

## Making a change

1. **Branch** from `main` (or fork the repo) and keep each change focused.
2. **Rebuild the UI** whenever you touch `web/`: `npm run build` updates the tracked files in `public/` (`desk.js`, `desk.css`, `index.html`). Include them in your commit.
3. **Add or update tests**:
   - UI/engine behaviour → a check in `checks/` (see [docs/TESTING.md](docs/TESTING.md)).
   - Desktop Rust logic → unit tests in `desktop/src-tauri/src/*.rs`.
   - Desktop Node hooks/config → `checks/desktop-verify.mjs`.
4. **Run the relevant checks** (at minimum):
   ```sh
   npm run typecheck
   npm run build
   npm run desktop:verify          # if you touched desktop/engine desktop hooks
   cd desktop/src-tauri && cargo test && cd ../..
   # plus the e2e suites: npm run test:e2e (needs a Chromium browser and ffmpeg)
   ```
5. **Update docs** — `README.md`, `docs/*`, and add an entry under `## [Unreleased]` in `CHANGELOG.md` when user-visible behaviour changes.
6. **Commit** with a clear message. We loosely follow conventional-style prefixes:
   - `feat(scope): …` — new feature
   - `fix(scope): …` — bug fix
   - `docs: …` — documentation
   - `test(scope): …` — tests/checks only
   - `chore(release): X.Y.Z` — version bump (see [docs/RELEASING.md](docs/RELEASING.md))
   - `ci(desktop): …` — workflow changes
7. **Open a pull request** using the template. Explain what changed and why, list the checks you ran, and add screenshots for UI changes (light **and** dark theme where relevant).

## Scope and design expectations

- **Local-first:** episode data, queue, library and preferences stay on the user's computer. Do not add telemetry, cloud sync, or network calls the user did not ask for.
- **Keep `npm start` working:** the desktop app is an additional shell around the same engine; changes to `src/` must not break the plain Node server.
- **Both themes:** UI changes should work in **Firn** (light) and **Nocturne** (dark) and at small window sizes (the desktop window can be resized very small).
- **Theme-aware chrome:** desktop menus/chrome belong in the app UI (or sync via `desktop_set_theme`), not in OS-drawn menus that ignore the theme.
- **Security defaults:** the desk binds `127.0.0.1` only; theater is opt-in and LAN-only; `/api/shutdown` stays token-gated; secrets (updater keys, passwords, `.env*`) never go in the repo.
- **No new runtime dependency without a reason:** keep the dependency surface small; `playwright-core` is only for automation/checks, the theater frontend has no bundler or framework.
- **Generated files:** `desktop/resources/` and `desktop/src-tauri/target/` are git-ignored; do not commit them. `public/` **is** tracked and must match a fresh `npm run build`.

## Reviewing & merging

- A maintainer reviews each PR. Expect feedback on tests, docs, theme parity and edge cases.
- Keep PRs mergeable: rebase or merge `main` as needed and re-run checks after resolving conflicts.
- Releases are cut by maintainers following [docs/RELEASING.md](docs/RELEASING.md); you do not need to bump the version in a feature PR.

## Licence

Episode Desk is released under the [MIT License](LICENSE). By submitting a pull request or contribution you agree that your contribution may be distributed under the same MIT License. Make sure any new third-party assets or dependencies you add are licence-compatible (add their notices to `licenses/` if they are bundled).
