# History sync

Zero-server, end-to-end encrypted sync (`src/main/sync/`, `src/main/core/history.ts`, `src/shared/sync.ts`) over user-chosen storage: Google Drive, OneDrive, Dropbox, WebDAV, any synced folder (iCloud Drive, etc.), or LAN peer-to-peer. Chrome Sync is closed (`electron-notes.md` section 4) and YARC holds no user data.

## Folder layout

Use folder directly if empty or contains `sync.json`, else `YARC Sync/` inside it.
- `sync.json`: plain JSON (format, folder ID, scrypt params/salt, check value, sealed keyring)
- `profiles/<device>`: sealed synced profiles (`syncKey` + name)
- `devices/<device>`: sealed device name + OS kind
- `sidebar/<device>`: sealed gzip LWW sidebar entries
- `history/<profile key>/<device>/<chunk>`: sealed gzip sequence-numbered records

All sub-root names are random 128-bit hex (`<userData>/Sync/device.json`, `Profile.syncKey` in `state.json`, chunk IDs); non-hex names (`.DS_Store`, conflicts, `.tmp`) are ignored. Devices write atomically (temp + rename) only to own files; `sync.json` updates only on init and password change.

## Encryption

- **KDF:** `scrypt(NFC(password), salt, N=2^17, r=8, p=1)` -> 32-byte master key (~0.3s, 128 MB). HKDF-SHA256 derives **check value** (stored in `sync.json` to distinguish wrong password from corruption) and **keyring key**.
- **Keyring & sealing:** Random 256-bit data keys (oldest first) sealed by keyring key; writes use newest data key. AES-256-GCM with 96-bit random nonce: `version(1) | key_id(8) | nonce(12) | ciphertext | tag(16)`. AAD authenticates header + relative folder path (`history/<profile>/<device>`, etc.), blocking file relocation/truncation.
- **Password change:** New salt, master key, and appended data key; changing device re-encrypts its own log; old data keys remain for reading peers. Peers detect check-value mismatch and prompt. Simultaneous changes: last `sync.json` wins.
- **Forgotten / empty password:** Unrecoverable without a synced device; reset deletes local sync files (`removeSyncFiles` / `RemoteMirror.clear`) and starts a new folder ID. Empty password still seals files with a zero-password key; Settings renders `syncExposure()` (`src/shared/sync.ts`) listing exact exposed types.
- **Saved key (`<userData>/Sync/key.json`):** Stores master key (never password), wrapped with `safeStorage` on Windows (DPAPI) and Linux (Secret Service). **Plain mode `0600` on macOS** (`electron-notes.md` section 8: no Developer ID -> keychain prompts on every update).

## The log

`SyncRecord` (`src/shared/sync.ts`): `visit` (`url, title, time`), `title` (`url, title, time`), `delete` (`url, time`), `clear` (`time`). Per-profile monotonic seq `1..N`, flushed ~10s after change (max 5,000/chunk) and on quit.

- **Reading & merge (`History.applyRemote`):** Per-peer cursor (`last_seq`) + read chunk list stored in `history.sqlite` within one transaction. Out-of-order chunks wait at gaps; unreadable/partial chunks retry next pass.
  - Skip `seq <= cursor` and duplicate `(url, time)` visits.
  - `delete`/`clear` purge matching visits `<= time` and persist as **tombstones** for offline peers.
  - **Skew clock:** Local history clock advances to newest merged remote timestamp, ignoring timestamps >24h in the future so one skewed clock cannot poison peers.
- **Compaction:** When a device has 16 chunks <1 MB, merges them into one chunk keeping original `[first..last]` range (preserving peer cursors) while dropping deleted visits, obsolete deletes, and superseded titles.
- **Profiles & devices:** Joining devices auto-match profiles by case-insensitive name to inherit `syncKey`; unmatched profiles mint a new key. `visits.device` tracks origin (`labelled` flag in `sync_meta` backfills pre-feature visits by URL+time once per history, skipping URLs in own log). `devices/<device>` caps names at 40 chars.
- **Excluded:** Incognito (`History(undefined)` in memory), Today tabs, canvases, extensions, site permissions.

## Spaces, pinned tabs and settings

Enabled via `Settings.syncSpaces` (`src/main/sync/sidebar-map.ts`, `space-link.ts`, `sidebar.ts`). Flattens sidebar into LWW keys `(value, time, device)` (`null` = tombstone): `profile/<sync key>`, `space/<id>`, `spaces`, `node/<id>`, `children/<space|folder>`, `favorite/<id>`, `favorites/<sync key>`, `look/<id>` (sent once), `bend/<id>`, `setting/<name>` (`setting/shortcuts/mac` vs `/other`).

- **Merge pass:** Diff current state against `<userData>/Sync/sidebar.json`, stamp changed keys with skew-protected clock, merge all `sidebar/<device>` files (each device keeps only keys where it currently wins), and rebuild sidebar preserving live `WebContents` for surviving tabs. Concurrent folder adds preserve both orders; orphaned children whose parent was deleted remotely are dropped.
- **Bend sync invariants:** Deleted Bends use `{ gone: true }` (NOT `null`, so pre-Bend YARC clients writing `null` over unknown keys cannot delete Bends). Unreadable/newer Bend records are untouched. Scripts always arrive/reset to **off** on arrival or remote script edit (`Bends.takeSynced`).
- **First sync (`space-link.ts`):** Fresh install adopts synced spaces directly; existing installs show *Link your spaces* to map local spaces to synced ones (merging pins/folders, adopting synced profile `syncKey` if unused) or keep separate.

## When things happen

Triggers: manual *Sync Now*, launch, recursive `fs.watch` (ignoring self-writes), window focus (30s cooldown), 5m fallback poll.
- **iCloud Drive:** Pre-macOS 14 `.name.icloud` placeholders trigger `brctl download`; macOS 14+ dataless files hydrate on async read. Missing/unmounted folder pauses sync.

## Cloud drives and your own server

OAuth/WebDAV remotes mirror into `<userData>/Sync/Remote` (`RemoteStore`: list/read/write/remove). Pass order: fetch -> engine -> upload. Polls on focus (30s) and 5m; pending quit changes flush to local mirror and upload next launch.

| Provider | Location | Scopes / Auth |
| --- | --- | --- |
| Google Drive | Hidden `appDataFolder` (path as filename) | `drive.appdata`, `openid`, `email` |
| OneDrive | `Apps/YARC` (Graph AppFolder) | `Files.ReadWrite.AppFolder`, `offline_access`, `openid`, `email` |
| Dropbox | `Apps/YARC` (Scoped App folder) | `files.metadata.read`, `files.content.read`, `files.content.write`, `account_info.read` |
| WebDAV | `YARC Sync` inside chosen URL | HTTP Basic (`http://` restricted to LAN) |

- **OAuth flow (`oauth.ts`):** RFC 8252 installed-app flow in a browser tab + PKCE + random state, listening on `http://localhost:47392/callback` (IPv4 + IPv6, 10m timeout). Refresh token / WebDAV password stored in `Sync/key.json`; access tokens memory-only. Google Drive desktop app folder cannot merge with `drive.appdata`.

## Registering YARC with the cloud drives

Public client IDs live in `src/main/sync/cloud-drives.ts` (redirect `http://localhost:47392/callback`):
- **Google Drive:** `GOOGLE_CLIENT_ID` + CI-baked `GOOGLE_CLIENT_SECRET` (`electron.vite.config.ts` — kept out of git for secret scanning); `docs/site` (`yenebeb.github.io`, no logo); testing mode caps at allowlisted users + 7d refresh tokens.
- **OneDrive:** Entra multi-tenant + personal, Mobile/desktop (`http://localhost:47392/callback`), *Allow public client flows*, app name `YARC` (`Apps/<name>`), `MICROSOFT_CLIENT_ID`.
- **Dropbox:** Scoped app-folder `YARC`, PKCE enabled (no secret), `DROPBOX_APP_KEY` (500-user dev cap).

## Nearby computers (proof of concept)

`src/main/sync/nearby.ts` syncs `<userData>/Sync/Nearby` on LAN:
- **Discovery:** UDP multicast `239.255.89.65:47391` (TTL 1, 5s) with 8B HMAC group ID, random launch ID, TCP port.
- **Crypto:** `pairingKey = scrypt(password, "yarc-sync nearby v1")` (empty password refused). Lower launch ID dials TCP; X25519 -> `HKDF(secret, salt=pairingKey, info=nonces+keys)` -> directional AES-256-GCM counter nonces (*limitation:* active MitM can offline-brute-force; needs PAKE).
- **Transfer:** Content-hash diff; owner-authoritative deletes; `sync.json` updates on higher `generation` (password change keeps dual listeners); mismatched folder IDs refuse to mix. Needs macOS Local Network / Windows Private Firewall approval.

## Turning it off

Clears saved key, OAuth tokens, cursors, tombstones, and `<userData>/Sync/Remote` copy. Local history and remote cloud files remain untouched until user deletes them.
