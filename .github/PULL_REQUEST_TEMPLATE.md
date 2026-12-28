## Summary

<!-- What does this PR change and why? Link related issues with "Fixes #123" / "Closes #123". -->

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] Desktop app / Tauri shell change
- [ ] UI / theme change (tested in Firn and Nocturne)
- [ ] Documentation only
- [ ] CI / release workflow
- [ ] Refactor / chore

## How was it tested?

<!-- List the commands/checks you ran and the result. -->

- [ ] `npm run typecheck`
- [ ] `npm run build` (and committed the rebuilt `public/` files, if `web/` changed)
- [ ] `npm run test:e2e` (or the relevant suites — name them below)
- [ ] `npm run desktop:verify`
- [ ] `cd desktop/src-tauri && cargo test`
- [ ] Built and launched the desktop app (`desktop:dev` / debug build) and tested the affected flow
- [ ] Not applicable (docs only)

Details:

## Screenshots / recordings

<!-- For UI changes, include before/after in light (Firn) and dark (Nocturne), and mention tiny-window behaviour if the layout changed. -->

## Checklist

- [ ] I read `CONTRIBUTING.md` and `CODE_OF_CONDUCT.md`.
- [ ] No secrets, tokens, `.env` values or signing keys are included.
- [ ] Docs updated (`README.md` / `docs/`) and an entry added under `## [Unreleased]` in `CHANGELOG.md` for user-visible changes.
- [ ] `npm start` still works for web-app changes, and the desktop app still works for desktop changes.
- [ ] I did not bump the version number (releases are cut separately via `docs/RELEASING.md`).
