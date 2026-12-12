# AI Apps (MCP)

Local Streamable HTTP MCP server letting external AI apps (Claude Code, Cursor, Codex) inspect and control opted-in spaces and Bends.

## Setup & Access

1. Enable in **Settings -> AI Apps** (off by default; persists across restarts until disabled or Stop).
2. Set each space to `Nothing` (default), `Read`, or `Act` (`Space.agentAccess`, never synced).
3. Connect to `http://127.0.0.1:47821/mcp` with `Authorization: Bearer <token>` (`agent-token` in app data; **New Token** revokes prior clients; stdio clients bridge via `mcp-remote`).

## Capabilities & Boundaries

- **Read**: `list_spaces`, `list_tabs`, `read_page` (compact a11y tree with `ref` IDs or text; wakes sleeping tabs in background), `find`, `screenshot` (visible window tabs only), `search_history` (only if all profile spaces are `Read`/`Act`), `inspect` (selectors + ancestors), `wait_for`, `list_bends`, `read_bend`.
- **Act**: `open_tab` (http/https Today tab), `navigate`, `click`/`type`/`press_key`/`scroll` (CDP; selects tab without stealing keyboard focus; `press_key` excludes shortcuts), `write_bend` (Act spaces only).
- **Excluded**: Cannot close tabs, run arbitrary JS, change settings, or read favorites, incognito windows, cookies, saved passwords, or files.

## Approval Gates (Act)

CDP request interception pauses and prompts on the dimmed page before:
- **Outbound mutations**: Non-GET right after agent input, or any non-GET from a typed page until navigation (pings/images/styles exempted). Windows/tabs opened by typed pages inherit interception, drop `window.opener`, and bypass Peek.
- **New host after read**: Navigating to an unseen exact host after any read (prevents URL exfiltration).
- **Sensitive fields**: Typing into password or card inputs.

Choices: *Deny* (Escape, or 2-min auto-deny), *Allow Once*, *Allow on <exact host>* (session), *Allow All for 30 min*. No keyboard allow. Allowances reset on Stop, disable, port change, or token rotation.

**Residual risk**: Scripts on typed pages can exfiltrate via GET/image; isolate sensitive logins in a separate profile. External app tools use their own permissions.

## Bends, Pause & Containment

- **Bends**: Agent scripts arrive off (editing approved script disables it); incognito Bends are read-only; external CSS `url()` is blocked until hosts are user-approved.
- **Pause / Tell**: Top status bar offers *Pause*, *Tell*, *Stop*. MCP is client-initiated, so notes ride on the held or next tool call (Stop drops queued notes).
- **Containment**: `127.0.0.1` only; requires Bearer token, rejects `Origin` headers, enforces `Host` = `127.0.0.1`/`localhost`; re-checks space level per call. Web data is wrapped in a per-read random-marker fence (user *Tell* notes stay outside); hidden elements (`display:none`, `aria-hidden`) are omitted.
- **Known limits**: Shared token/allowances across clients; `read_bend` exposes all space IDs of a shared Bend; in-flight prompt can still be approved after space revocation; 15s redirect timeout race; `inspect` scrolls and hits topmost element; concurrent `type` calls contend for focus; new Bends cap at 100 Act spaces.
