# Releasing a new version

This is the field guide for "I changed something — rebuild and publish a new Episode Desk version". It covers the web/engine release and the desktop installers (Windows, macOS, Linux) plus the auto-update manifest.

The desktop workflow (`.github/workflows/desktop.yml`) does the actual building and publishing when you push a `v*` tag. Releases are **public GitHub Releases**; installed desktop apps poll `https://github.com/billighost/Episode-Desk/releases/latest/download/latest.json` anonymously, so the repository must stay **public** for auto-update to work.

## One-time setup (already done for this repo)

1. **Repository visibility:** public.
2. **Signing key pair** for the Tauri updater (minisign). Generate once:

   ```sh
   node node_modules/@tauri-apps/cli/tauri.js signer generate -w "$HOME/.tauri/episode-desk.key"
   ```

   This creates:
   - `~/.tauri/episode-desk.key` — the **private** key (keep it out of the repo; `.gitignore` ignores `*.key`). Back it up somewhere safe offline.
   - `~/.tauri/episode-desk.key.pub` — the public key. Put its base64 contents (the two-line file, base64-encoded) into `desktop/src-tauri/tauri.conf.json` under `plugins.updater.pubkey`.

3. **GitHub Actions secrets** (repo → Settings → Secrets and variables → Actions):
   - `TAURI_SIGNING_PRIVATE_KEY` — the contents of the private key file (not a path; the workflow has no key file)
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — the password you chose when generating the key (empty only if you chose no password, which is not recommended)

   Never commit the private key or password. If a secret is ever exposed, treat it as compromised: rotate to a new key pair, publish a release manually, and tell users they must reinstall (see [Update signing keys](#update-signing-keys)).

4. **Workflow permissions:** the workflow uses the automatic `GITHUB_TOKEN` with `contents: write` (declared in the workflow) to create the release and upload assets.

## Version bump checklist

Use semantic versioning (`MAJOR.MINOR.PATCH`). The version must match in **four** places:

| File | Field |
|---|---|
| `package.json` | `"version"` (also drives `/api/health` version and bundled resources) |
| `package-lock.json` | root `"version"` + `packages[""].version` |
| `desktop/src-tauri/Cargo.toml` | `[package] version` |
| `desktop/src-tauri/tauri.conf.json` | `"version"` |
| `desktop/src-tauri/Cargo.lock` | the `episode-desk` package entry (synced by Cargo, not by hand) |

Updating `package.json` + lock easily:

```sh
npm version 3.2.0 --no-git-tag-version
```

Then edit `desktop/src-tauri/Cargo.toml` and `desktop/src-tauri/tauri.conf.json` to `3.2.0`, and refresh the lockfile:

```sh
cd desktop/src-tauri
cargo check          # updates the episode-desk entry in Cargo.lock
cd ../..
```

Also update:

- `CHANGELOG.md` — move the Unreleased items under `## [3.2.0] - YYYY-MM-DD`.
- `README.md` — the download table links and filenames (`Episode.Desk_3.2.0_...`), the version badge and the footer version.
- Any other doc that pins the current version (grep for the old version number).

> If you only changed documentation or other files that are not in the workflow's path filter, also touch one of the watched paths (a version bump in `package.json` already does this). You can always start the workflow manually from the Actions tab (**Desktop → Run workflow**) to test builds without publishing.

## Rebuild & verify locally (recommended before tagging)

```sh
npm ci
npm run typecheck
npm run build                       # updates public/ (tracked)
npm run desktop:prepare             # web build + engine bundle + Node/FFmpeg for this OS
npm run desktop:verify
npm run test:e2e                    # the browser/API suites (needs a Chromium browser + ffmpeg)
cd desktop/src-tauri && cargo test && cd ../..
```

Optional full local installer build (release mode, ~several minutes):

```sh
# Signing key must be in the environment for updater artifacts:
#   TAURI_SIGNING_PRIVATE_KEY=/path/to/episode-desk.key
#   TAURI_SIGNING_PRIVATE_KEY_PASSWORD=...
npm run desktop:build
# installers: desktop/src-tauri/target/release/bundle/{nsis,msi,deb,appimage,dmg,macos}
```

If you do not have the signing key at hand and just want local installers, disable updater artifacts for that build:

```sh
npm run desktop:build -- --config '{"bundle":{"createUpdaterArtifacts":false}}'
```

Local builds are signed with whatever key you pass; CI builds are the ones published.

## Publish the release

1. Make sure your working tree is clean and contains the version bump, `CHANGELOG.md`, README and `public/` rebuild:

   ```sh
   git status
   git add -A
   git commit -m "chore(release): 3.2.0"
   ```

2. Tag and push both the branch and the tag:

   ```sh
   git tag v3.2.0
   git push origin main
   git push origin v3.2.0
   ```

   Pushing the tag triggers the **Desktop** workflow. Pushing `main` may also start a non-release run for the same commit; the tag run is the one that publishes.

3. Watch the workflow in **GitHub → Actions → Desktop**:

   - **Verify engine + desktop resources** — typecheck, build, prepare, `desktop-verify`.
   - **Build windows-x64 / linux-x64 / macos-arm64 / macos-x64** — each runs `desktop-prepare` for its target, `desktop-verify`, `tauri-action` (builds bundles, signs updater artifacts with the secrets, creates the release on tag runs, uploads everything, merges `latest.json`), then a smoke test:
     - Windows: silent-installs the NSIS build into a temp dir and runs `checks/desktop-smoke.mjs` against it.
     - Linux: runs the AppImage under `xvfb-run` with `desktop-smoke.mjs`.
     - macOS: runs the built `.app` binary with `desktop-smoke.mjs`.
   - **Verify release assets** — anonymously fetches `https://github.com/billighost/Episode-Desk/releases/latest/download/latest.json` and checks that `windows-x86_64`, `darwin-aarch64`, `darwin-x86_64` and `linux-x86_64` entries are present with signatures.

4. If the `macos-arm64` (or `macos-x64`) job is cancelled with an empty runner, that is GitHub arm64 runner capacity. Re-run failed jobs:

   ```sh
   gh run rerun <run-id> --failed
   ```

   or use **Re-run failed jobs** in the Actions UI. The same for a rare headless `hdiutil` "Resource busy" failure while building the x64 DMG.

5. If a build fails for a real code/config reason, fix it, commit, and either:
   - move the tag to the fixed commit (only for a release that has not been announced/installed broadly):

     ```sh
     git tag -f v3.2.0 <fixed-commit>
     git push --force origin v3.2.0
     ```

     or
   - bump the patch version (preferred once users may have installed the release): repeat the checklist with `3.2.1` and publish `v3.2.1`. `latest.json` points at the newest non-prerelease release, so clients on 3.2.0 will be offered 3.2.1.

## Post-release checks

1. Open the Release page: it should list installers for all platforms, `.sig` files, `.app.tar.gz` update bundles, and `latest.json`. The release body comes from the workflow (`releaseBody`).
2. Verify `latest.json`:

   ```sh
   curl -fsSL https://github.com/billighost/Episode-Desk/releases/latest/download/latest.json
   ```

   It should show `"version": "3.2.0"` and platforms `windows-x86_64` (NSIS preferred), `darwin-aarch64`, `darwin-x86_64`, `linux-x86_64` (plus `linux-x86_64-appimage` / `-deb` variants and `windows-x86_64-nsis` / `-msi` keys emitted by tauri-action).
3. Offline signature check of a downloaded artifact (optional but recommended):

   ```sh
   node checks/desktop-update-verify.mjs \
     --manifest latest.json --platform windows-x86_64 \
     --file "Episode.Desk_3.2.0_x64-setup.exe" \
     --sig "Episode.Desk_3.2.0_x64-setup.exe.sig"
   ```

4. Live update smoke test: install the **previous** version (for example 3.1.1) on a test machine, launch it, wait for the update prompt (or use File → Check for Updates…), install, and confirm the app restarts at the new version (About dialog / `/api/health` on the local engine).
5. Update the download table in `README.md` to the new version if you have not already (the direct links are versioned).

## Manual / test builds without a release

Use **Actions → Desktop → Run workflow** (`workflow_dispatch`) on any branch. It runs the same verify + build matrix + smoke tests, but `tauri-action` gets empty `tagName`/`releaseName`, so it uploads artifacts to the workflow run instead of creating a release. Download them from the run's **Artifacts** section.

## Update signing keys

- **Same key forever is simplest.** Existing installs embed the public key from their build; a new pubkey means old installs cannot verify new releases and the updater will fail until users download a fresh installer manually.
- To rotate: generate a new key, update `plugins.updater.pubkey` in `tauri.conf.json`, replace both GitHub secrets, bump the version, publish, and announce that users must reinstall once.
- **Back up the private key and its password** outside the repo (password manager / encrypted offline copy). Losing them means you can never sign another update for existing installs.

## What gets published

On a tag run, `tauri-action` creates/updates the GitHub Release `vX.Y.Z` and uploads:

| Platform | Assets |
|---|---|
| Windows | `Episode.Desk_X.Y.Z_x64-setup.exe` + `.sig`, `Episode.Desk_X.Y.Z_x64_en-US.msi` + `.sig` |
| macOS arm64 | `Episode.Desk_X.Y.Z_aarch64.dmg`, `Episode.Desk_aarch64.app.tar.gz` + `.sig` |
| macOS x64 | `Episode.Desk_X.Y.Z_x64.dmg`, `Episode.Desk_x64.app.tar.gz` + `.sig` |
| Linux | `Episode.Desk_X.Y.Z_amd64.AppImage` + `.sig`, `Episode.Desk_X.Y.Z_amd64.deb` + `.sig` |
| Shared | `latest.json` (merged across matrix jobs by `includeUpdaterJson: true`) |

`.sig` files and `latest.json` are updater metadata; only the installers are for manual download.

## Troubleshooting releases

| Problem | Fix |
|---|---|
| `latest.json` missing a platform | Check that job built and `tauri-action` ran with signing secrets; `release-assets` will fail loudly if a key is missing. Re-run failed jobs after fixing. |
| `macos-arm64` cancelled with empty runner | GitHub capacity — re-run the job. |
| `hdiutil` "Resource busy" on macOS | Re-run the job (headless DMG flake). |
| Verify job fails on updater signature fixture | Fixture bytes changed (e.g. line-ending conversion). `.gitattributes` marks `checks/fixtures/desktop-update/** -text`; make sure it is intact and the files are checked out with LF. |
| `improperly encrypted secret` / signing errors | `TAURI_SIGNING_PRIVATE_KEY` must be the key file contents and the password must match what encrypted it. Re-enter the secrets carefully (no surrounding quotes). |
| Release created as draft / not "latest" | Workflow sets `releaseDraft: false`, `prerelease: false`; make sure you did not mark it prerelease manually. `latest.json` is fetched from the latest non-prerelease release. |
| Auto-update says "could not check for updates" | Repo/Releases must be public; a stalled request times out after 15 s by design and logs to `desktop.log`. |
