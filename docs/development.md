# Development & Releases

Setup/PR checklist: [CONTRIBUTING.md](../CONTRIBUTING.md). Architecture: [architecture.md](architecture.md).

## Releases

- **Daily cadence**: At 04:17 UTC, `release.yml` tags `main` if merged PRs since the last tag change the app (default patch; `release:minor`/`release:major` override; `release:now` ships on merge; `release:skip`, `[skip release]`, or workflow/docs/test/root-MD-only PRs skip).
- **Versioning & checks**: Version lives in git tags (`package.json` stays `0.0.0-dev`; CI stamps tag). PRs dry-run packaging + `actionlint`; releases publish only when Win/macOS/Linux pass.
- **Update signing**: Win installers (`latest.yml`) and macOS `-mac.zip` verify Ed25519 `.sig` against `UPDATE_PUBLIC_KEY` (`src/main/update/update-signature.ts`; secret `MAC_UPDATE_SIGNING_KEY`). Keygen: `node --experimental-strip-types scripts/sign-update.mts keygen <file>` (rotating needs reinstall).

## Electron Security Updates

Dependabot (1-day cooldown) opens daily PRs. `dependabot-automerge.yml` merges patch/minor Electron bumps with `release:now` (`release.json` triggers 1-day relaunch card vs 7); other patch/minor bumps get `release:skip`; majors stay manual.
