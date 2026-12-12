import { BrowserWindow, nativeTheme } from 'electron'

export interface AuthDialogInfo {
  host: string
  realm: string
  isProxy: boolean
}

export interface AuthCredentials {
  username: string
  password: string
}

export interface PromptDialogInfo {
  origin: string
  message: string
  defaultValue: string
}

const SUBMIT_PREFIX = 'https://yarc-modal.invalid/submit#'
const CANCEL_URL = 'https://yarc-modal.invalid/cancel'

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function themeCss(dark: boolean): string {
  return dark
    ? `
      :root {
        --bg: #1c1f26;
        --fg: #eef1f6;
        --muted: #9aa4b2;
        --input-bg: #12151a;
        --border: #313744;
        --accent: #4c8dff;
        --accent-fg: #ffffff;
        --btn-bg: #2a2f3a;
        --btn-fg: #eef1f6;
      }
    `
    : `
      :root {
        --bg: #f6f8fa;
        --fg: #181c22;
        --muted: #586272;
        --input-bg: #ffffff;
        --border: #d0d7de;
        --accent: #2563eb;
        --accent-fg: #ffffff;
        --btn-bg: #e8ecf0;
        --btn-fg: #181c22;
      }
    `
}

function baseCss(dark: boolean): string {
  return `
    ${themeCss(dark)}
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: var(--bg);
      color: var(--fg);
      font: 13px/1.45 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      user-select: none;
    }
    form {
      display: flex;
      flex-direction: column;
      height: 100%;
      padding: 18px 20px 16px;
      gap: 10px;
    }
    h1 {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      word-break: break-word;
    }
    p {
      margin: 0;
      color: var(--muted);
      font-size: 12px;
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 64px;
      overflow-y: auto;
    }
    label {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 12px;
      color: var(--muted);
    }
    input {
      width: 100%;
      padding: 7px 9px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--input-bg);
      color: var(--fg);
      font: inherit;
      outline: none;
    }
    input:focus {
      border-color: var(--accent);
    }
    .actions {
      margin-top: auto;
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      padding-top: 6px;
    }
    button {
      padding: 6px 14px;
      border-radius: 6px;
      border: 1px solid transparent;
      font: inherit;
      font-weight: 500;
      cursor: pointer;
    }
    button[type="button"] {
      background: var(--btn-bg);
      color: var(--btn-fg);
      border-color: var(--border);
    }
    button[type="submit"] {
      background: var(--accent);
      color: var(--accent-fg);
    }
  `
}

function openModal<T>(
  parent: BrowserWindow | undefined,
  title: string,
  height: number,
  html: string,
  parsePayload: (raw: unknown) => T | null
): Promise<T | null> {
  const validParent = parent && !parent.isDestroyed() ? parent : undefined
  const dark = nativeTheme.shouldUseDarkColors
  return new Promise<T | null>((resolve) => {
    let settled = false
    const settle = (value: T | null): void => {
      if (settled) return
      settled = true
      resolve(value)
    }

    const win = new BrowserWindow({
      parent: validParent,
      modal: Boolean(validParent),
      title,
      width: 420,
      height,
      resizable: false,
      minimizable: false,
      maximizable: false,
      autoHideMenuBar: true,
      show: false,
      backgroundColor: dark ? '#1c1f26' : '#f6f8fa',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })

    win.setMenuBarVisibility(false)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event, navUrl) => {
      event.preventDefault()
      if (navUrl.startsWith(SUBMIT_PREFIX)) {
        try {
          const decoded = JSON.parse(decodeURIComponent(navUrl.slice(SUBMIT_PREFIX.length))) as unknown
          settle(parsePayload(decoded))
        } catch {
          settle(null)
        }
      } else {
        settle(null)
      }
      if (!win.isDestroyed()) win.close()
    })
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.show()
    })
    win.on('closed', () => settle(null))
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {
      settle(null)
      if (!win.isDestroyed()) win.close()
    })
  })
}

export async function showAuthDialog(
  parent: BrowserWindow | undefined,
  info: AuthDialogInfo
): Promise<AuthCredentials | null> {
  if (process.env.YARC_TEST === '1') {
    const mock = (globalThis as { __yarcMockAuth?: (arg: AuthDialogInfo) => AuthCredentials | null | Promise<AuthCredentials | null> })
      .__yarcMockAuth
    return typeof mock === 'function' ? await mock(info) : null
  }

  const dark = nativeTheme.shouldUseDarkColors
  const heading = info.isProxy ? `Sign in to proxy ${escapeHtml(info.host)}` : `Sign in to ${escapeHtml(info.host)}`
  const realmLine = info.realm ? `<p>${escapeHtml(info.realm)}</p>` : ''
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>${baseCss(dark)}</style>
</head>
<body>
  <form id="f">
    <h1>${heading}</h1>
    ${realmLine}
    <label>Username
      <input id="u" type="text" autocomplete="username" autofocus>
    </label>
    <label>Password
      <input id="p" type="password" autocomplete="current-password">
    </label>
    <div class="actions">
      <button id="cancel" type="button">Cancel</button>
      <button type="submit">Sign In</button>
    </div>
  </form>
  <script>
    const f = document.getElementById('f');
    const u = document.getElementById('u');
    const p = document.getElementById('p');
    const cancel = () => { window.location.href = ${JSON.stringify(CANCEL_URL)}; };
    document.getElementById('cancel').addEventListener('click', cancel);
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } });
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      window.location.href = ${JSON.stringify(SUBMIT_PREFIX)} + encodeURIComponent(JSON.stringify({ username: u.value, password: p.value }));
    });
  </script>
</body>
</html>`

  return openModal<AuthCredentials>(parent, 'Sign In', 285, html, (raw) => {
    if (!raw || typeof raw !== 'object') return null
    const obj = raw as { username?: unknown; password?: unknown }
    if (typeof obj.username !== 'string' || typeof obj.password !== 'string') return null
    return { username: obj.username, password: obj.password }
  })
}

export async function showPromptDialog(
  parent: BrowserWindow | undefined,
  info: PromptDialogInfo
): Promise<string | null> {
  if (process.env.YARC_TEST === '1') {
    const mock = (globalThis as { __yarcMockPrompt?: (arg: PromptDialogInfo) => string | null | Promise<string | null> })
      .__yarcMockPrompt
    return typeof mock === 'function' ? await mock(info) : null
  }

  const dark = nativeTheme.shouldUseDarkColors
  const originText = escapeHtml(info.origin || 'This page')
  const msgText = escapeHtml(info.message)
  const defText = escapeHtml(info.defaultValue)
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>${baseCss(dark)}</style>
</head>
<body>
  <form id="f">
    <h1>${originText} says</h1>
    <p>${msgText}</p>
    <input id="v" type="text" value="${defText}" autofocus>
    <div class="actions">
      <button id="cancel" type="button">Cancel</button>
      <button type="submit">OK</button>
    </div>
  </form>
  <script>
    const f = document.getElementById('f');
    const v = document.getElementById('v');
    v.select();
    const cancel = () => { window.location.href = ${JSON.stringify(CANCEL_URL)}; };
    document.getElementById('cancel').addEventListener('click', cancel);
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } });
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      window.location.href = ${JSON.stringify(SUBMIT_PREFIX)} + encodeURIComponent(JSON.stringify({ value: v.value }));
    });
  </script>
</body>
</html>`

  return openModal<string>(parent, 'Prompt', 240, html, (raw) => {
    if (!raw || typeof raw !== 'object') return null
    const obj = raw as { value?: unknown }
    return typeof obj.value === 'string' ? obj.value : null
  })
}
