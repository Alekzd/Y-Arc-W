// MV3 chrome.userScripts preload:
// 1) In extension service workers & extension pages: installs chrome.userScripts and
//    chrome.runtime.onUserScriptConnect / onUserScriptMessage (runs before electron-chrome-extensions freezes chrome).
// 2) In web pages (http/https): loads matching user scripts into per-extension isolated worlds with configured CSP
//    and optional private chrome.runtime messaging bridge.
import { contextBridge, ipcRenderer, webFrame } from 'electron'
import { PAGE_IPC } from '../shared/ipc'

type Invoke = (method: string, arg: unknown) => Promise<{ value?: unknown; error?: string }>
type SendPort = (payload: Record<string, unknown>) => void
type EventListener = (event: Record<string, unknown>) => void
type SubscribeEvents = (listener: EventListener) => void

interface FrameUserScriptPayload {
  extId: string
  scriptId: string
  world: 'MAIN' | 'USER_SCRIPT'
  worldNum: number
  runAt: 'document_start' | 'document_end' | 'document_idle'
  securityOrigin: string
  csp: string
  messaging: boolean
  sources: { code: string; url: string }[]
}

// Serialized into the extension service worker / extension page main world.
function installInExtensionWorld(bridgeKey: string, initialAllowed: boolean | null): void {
  const g = globalThis as unknown as Record<string, unknown> & {
    chrome?: {
      runtime?: {
        id?: string
        getManifest?: () => { permissions?: string[]; optional_permissions?: string[] }
        onUserScriptConnect?: unknown
        onUserScriptMessage?: unknown
      }
      userScripts?: unknown
    }
  }
  const bridge = g[bridgeKey] as { invoke: Invoke; sendPort: SendPort; subscribeEvents: SubscribeEvents } | undefined
  try {
    delete g[bridgeKey]
  } catch {}
  if (!bridge) return
  const { invoke, sendPort, subscribeEvents } = bridge
  const chrome = g.chrome
  if (!chrome?.runtime?.id) return
  const manifest = chrome.runtime.getManifest?.()
  const perms = Array.isArray(manifest?.permissions) ? manifest.permissions : []
  const optPerms = Array.isArray(manifest?.optional_permissions) ? manifest.optional_permissions : []
  if (!perms.includes('userScripts') && !optPerms.includes('userScripts')) return

  const DENIED_ERROR = "The 'userScripts' API is only available for users with the 'Allow User Scripts' toggle enabled."
  let allowed = typeof initialAllowed === 'boolean' ? initialAllowed : perms.includes('userScripts')

  const makeEvent = <T extends (...args: never[]) => unknown>() => {
    const listeners = new Set<T>()
    return {
      addListener(fn: T) {
        if (typeof fn === 'function') listeners.add(fn)
      },
      removeListener(fn: T) {
        listeners.delete(fn)
      },
      hasListener(fn: T) {
        return listeners.has(fn)
      },
      hasListeners() {
        return listeners.size > 0
      },
      _listeners: listeners
    }
  }

  const onUserScriptConnect = makeEvent<(port: unknown) => void>()
  const onUserScriptMessage = makeEvent<(msg: unknown, sender: unknown, sendResponse: (r?: unknown) => void) => unknown>()
  const runtime = chrome.runtime as Record<string, unknown>
  Object.defineProperty(runtime, 'onUserScriptConnect', {
    value: {
      addListener: onUserScriptConnect.addListener,
      removeListener: onUserScriptConnect.removeListener,
      hasListener: onUserScriptConnect.hasListener,
      hasListeners: onUserScriptConnect.hasListeners
    },
    enumerable: true,
    configurable: true
  })
  Object.defineProperty(runtime, 'onUserScriptMessage', {
    value: {
      addListener: onUserScriptMessage.addListener,
      removeListener: onUserScriptMessage.removeListener,
      hasListener: onUserScriptMessage.hasListener,
      hasListeners: onUserScriptMessage.hasListeners
    },
    enumerable: true,
    configurable: true
  })

  interface SwPort {
    name: string
    sender: unknown
    postMessage: (msg: unknown) => void
    disconnect: () => void
    onMessage: { addListener: (fn: (m: unknown, p: SwPort) => void) => void; removeListener: (fn: (m: unknown, p: SwPort) => void) => void; hasListener: (fn: (m: unknown, p: SwPort) => void) => boolean; hasListeners: () => boolean }
    onDisconnect: { addListener: (fn: (p: SwPort) => void) => void; removeListener: (fn: (p: SwPort) => void) => void; hasListener: (fn: (p: SwPort) => void) => boolean; hasListeners: () => boolean }
    _emitMessage: (msg: unknown) => void
    _emitDisconnect: () => void
  }

  const ports = new Map<string, SwPort>()

  subscribeEvents((ev) => {
    if (!ev || typeof ev !== 'object') return
    if (ev.type === 'allowed') {
      allowed = Boolean(ev.allowed)
      return
    }
    if (ev.type === 'portConnect') {
      const portId = String(ev.portId ?? '')
      if (!portId) return
      const msgEv = makeEvent<(msg: unknown, port: SwPort) => void>()
      const discEv = makeEvent<(port: SwPort) => void>()
      let disconnected = false
      const port: SwPort = {
        name: typeof ev.name === 'string' ? ev.name : '',
        sender: ev.sender,
        postMessage(msg: unknown) {
          if (disconnected) throw new Error('Attempting to use a disconnected port object')
          sendPort({ op: 'post', portId, msg })
        },
        disconnect() {
          if (disconnected) return
          disconnected = true
          ports.delete(portId)
          sendPort({ op: 'disconnect', portId })
        },
        onMessage: {
          addListener: msgEv.addListener,
          removeListener: msgEv.removeListener,
          hasListener: msgEv.hasListener,
          hasListeners: msgEv.hasListeners
        },
        onDisconnect: {
          addListener: discEv.addListener,
          removeListener: discEv.removeListener,
          hasListener: discEv.hasListener,
          hasListeners: discEv.hasListeners
        },
        _emitMessage(msg: unknown) {
          if (disconnected) return
          for (const fn of [...msgEv._listeners]) {
            try {
              fn(msg, port)
            } catch (err) {
              console.error(err)
            }
          }
        },
        _emitDisconnect() {
          if (disconnected) return
          disconnected = true
          ports.delete(portId)
          for (const fn of [...discEv._listeners]) {
            try {
              fn(port)
            } catch (err) {
              console.error(err)
            }
          }
        }
      }
      ports.set(portId, port)
      for (const fn of [...onUserScriptConnect._listeners]) {
        try {
          fn(port)
        } catch (err) {
          console.error(err)
        }
      }
      return
    }
    if (ev.type === 'portMessage') {
      ports.get(String(ev.portId ?? ''))?._emitMessage(ev.msg)
      return
    }
    if (ev.type === 'portDisconnect') {
      ports.get(String(ev.portId ?? ''))?._emitDisconnect()
      return
    }
    if (ev.type === 'message') {
      const reqId = String(ev.reqId ?? '')
      if (!reqId) return
      let replied = false
      const sendResponse = (value?: unknown) => {
        if (replied) return
        replied = true
        sendPort({ op: 'reply', reqId, value })
      }
      let keepOpen = false
      for (const fn of [...onUserScriptMessage._listeners]) {
        try {
          const ret = fn(ev.msg, ev.sender, sendResponse)
          if (ret === true) keepOpen = true
          else if (ret && typeof (ret as Promise<unknown>).then === 'function') {
            keepOpen = true
            ;(ret as Promise<unknown>).then(
              (val) => sendResponse(val),
              (err) => {
                if (replied) return
                replied = true
                sendPort({ op: 'reply', reqId, error: String(err) })
              }
            )
          }
        } catch (err) {
          console.error(err)
        }
      }
      if (!keepOpen && !replied) sendResponse(undefined)
    }
  })

  void invoke('isAllowed', undefined)
    .then((r) => {
      if (typeof r?.value === 'boolean') allowed = r.value
    })
    .catch(() => {})

  const call =
    (method: string) =>
    (...args: unknown[]) => {
      if (!allowed) throw new Error(DENIED_ERROR)
      const callback = typeof args.at(-1) === 'function' ? (args.pop() as (value?: unknown) => void) : undefined
      const result = invoke(method, args[0]).then((r) => {
        if (r?.error !== undefined) throw new Error(r.error)
        return r?.value
      })
      if (!callback) return result
      result.then(callback, (err: unknown) => {
        console.error(err)
        callback()
      })
    }

  const methods = [
    'register',
    'update',
    'unregister',
    'getScripts',
    'configureWorld',
    'getWorldConfigurations',
    'resetWorldConfiguration'
  ]
  const api = {
    ...Object.fromEntries(methods.map((m) => [m, call(m)])),
    ExecutionWorld: { MAIN: 'MAIN', USER_SCRIPT: 'USER_SCRIPT' }
  }
  Object.defineProperty(chrome, 'userScripts', { value: api, enumerable: true, configurable: true })
}

function randomChannelToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  }
  return `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
}

function buildWorldRuntimeBridgeCode(extId: string, toPreloadEvent: string, toWorldEvent: string): string {
  const idLit = JSON.stringify(extId)
  const outLit = JSON.stringify(toPreloadEvent)
  const inLit = JSON.stringify(toWorldEvent)
  return `(() => {
    const extId = ${idLit};
    const outEvt = ${outLit};
    const inEvt = ${inLit};
    const ports = new Map();
    const pendingMsgs = new Map();
    let seq = 0;

    const sendToPreload = (payload) => {
      document.dispatchEvent(new MessageEvent(outEvt, { data: JSON.stringify(payload) }));
    };

    const makeEvent = () => {
      const set = new Set();
      return {
        addListener(fn) { if (typeof fn === 'function') set.add(fn); },
        removeListener(fn) { set.delete(fn); },
        hasListener(fn) { return set.has(fn); },
        hasListeners() { return set.size > 0; },
        _emit(...args) { for (const fn of [...set]) { try { fn(...args); } catch (e) { console.error(e); } } }
      };
    };

    document.addEventListener(inEvt, (ev) => {
      let data;
      try { data = JSON.parse(ev.data); } catch { return; }
      if (!data || typeof data !== 'object') return;
      if (data.op === 'message') {
        const p = ports.get(data.portId);
        if (p) p._onMessage(data.msg);
      } else if (data.op === 'disconnect') {
        const p = ports.get(data.portId);
        if (p) p._onDisconnect();
      } else if (data.op === 'reply') {
        const req = pendingMsgs.get(data.reqId);
        if (!req) return;
        pendingMsgs.delete(data.reqId);
        if (data.error !== undefined) req.reject(new Error(data.error));
        else req.resolve(data.value);
      }
    });

    const runtime = {
      id: extId,
      lastError: undefined,
      getURL(path = '') {
        return 'chrome-extension://' + extId + '/' + String(path).replace(/^\\/+/, '');
      },
      connect(arg1, arg2) {
        const info = typeof arg1 === 'object' && arg1 !== null ? arg1 : (typeof arg2 === 'object' && arg2 !== null ? arg2 : {});
        const portId = 'p_' + (++seq);
        const name = typeof info.name === 'string' ? info.name : '';
        const onMessage = makeEvent();
        const onDisconnect = makeEvent();
        let closed = false;
        const port = {
          name,
          postMessage(msg) {
            if (closed) throw new Error('Attempting to use a disconnected port object');
            sendToPreload({ op: 'post', portId, msg });
          },
          disconnect() {
            if (closed) return;
            closed = true;
            ports.delete(portId);
            sendToPreload({ op: 'disconnect', portId });
          },
          onMessage: { addListener: onMessage.addListener, removeListener: onMessage.removeListener, hasListener: onMessage.hasListener, hasListeners: onMessage.hasListeners },
          onDisconnect: { addListener: onDisconnect.addListener, removeListener: onDisconnect.removeListener, hasListener: onDisconnect.hasListener, hasListeners: onDisconnect.hasListeners },
          _onMessage(msg) { if (!closed) onMessage._emit(msg, port); },
          _onDisconnect() {
            if (closed) return;
            closed = true;
            ports.delete(portId);
            onDisconnect._emit(port);
          }
        };
        ports.set(portId, port);
        sendToPreload({ op: 'connect', portId, name });
        return port;
      },
      sendMessage(...args) {
        const cb = typeof args[args.length - 1] === 'function' ? args.pop() : undefined;
        const msg = args.length >= 2 && typeof args[0] === 'string' ? args[1] : args[0];
        const reqId = 'm_' + (++seq);
        const promise = new Promise((resolve, reject) => {
          pendingMsgs.set(reqId, { resolve, reject });
          sendToPreload({ op: 'sendMessage', reqId, msg });
        });
        if (!cb) return promise;
        promise.then(
          (val) => { runtime.lastError = undefined; cb(val); },
          (err) => { runtime.lastError = { message: String(err && err.message || err) }; cb(undefined); runtime.lastError = undefined; }
        );
      }
    };

    const g = globalThis;
    if (!g.chrome) g.chrome = {};
    g.chrome.runtime = runtime;
    if (!g.browser) g.browser = g.chrome;
    else if (!g.browser.runtime) g.browser.runtime = runtime;
  })();`
}

function runUserScriptsInWebPage(): void {
  if (!webFrame) return
  const scripts = ipcRenderer.sendSync(PAGE_IPC.userScriptsFrame, location.href, window === window.top) as FrameUserScriptPayload[] | undefined
  if (!Array.isArray(scripts) || scripts.length === 0) return

  const worldReady = new Map<number, Promise<unknown>>()
  const worldChannels = new Map<string, Set<string>>()

  const ensureWorld = (script: FrameUserScriptPayload): Promise<unknown> => {
    if (script.world !== 'USER_SCRIPT') return Promise.resolve()
    const existing = worldReady.get(script.worldNum)
    if (existing) return existing
    webFrame.setIsolatedWorldInfo(script.worldNum, {
      name: `UserScript ${script.extId}`,
      securityOrigin: script.securityOrigin,
      csp: script.csp
    })
    if (!script.messaging) {
      const ready = Promise.resolve()
      worldReady.set(script.worldNum, ready)
      return ready
    }
    const toPreload = `__yarc_usp_${randomChannelToken()}`
    const toWorld = `__yarc_usw_${randomChannelToken()}`
    let extTargets = worldChannels.get(script.extId)
    if (!extTargets) {
      extTargets = new Set()
      worldChannels.set(script.extId, extTargets)
    }
    extTargets.add(toWorld)
    document.addEventListener(toPreload, (ev) => {
      const detail = (ev as MessageEvent<string>).data
      let payload: Record<string, unknown>
      try {
        payload = JSON.parse(detail) as Record<string, unknown>
      } catch {
        return
      }
      if (!payload || typeof payload !== 'object') return
      if (payload.op === 'sendMessage') {
        const reqId = String(payload.reqId ?? '')
        void ipcRenderer
          .invoke(PAGE_IPC.userScriptsPort, { op: 'sendMessage', extId: script.extId, msg: payload.msg })
          .then((res: { value?: unknown; error?: string } | undefined) => {
            document.dispatchEvent(
              new MessageEvent(toWorld, {
                data: JSON.stringify({ op: 'reply', reqId, value: res?.value, error: res?.error })
              })
            )
          })
          .catch((err) => {
            document.dispatchEvent(
              new MessageEvent(toWorld, { data: JSON.stringify({ op: 'reply', reqId, error: String(err) }) })
            )
          })
        return
      }
      ipcRenderer.send(PAGE_IPC.userScriptsPort, { ...payload, extId: script.extId })
    })
    const ready = webFrame
      .executeJavaScriptInIsolatedWorld(script.worldNum, [{ code: buildWorldRuntimeBridgeCode(script.extId, toPreload, toWorld) }])
      .catch(() => {})
    worldReady.set(script.worldNum, ready)
    return ready
  }

  ipcRenderer.on(PAGE_IPC.userScriptsPort, (_ev, raw: unknown) => {
    if (!raw || typeof raw !== 'object') return
    const data = raw as Record<string, unknown>
    const detail = JSON.stringify(data)
    const extId = typeof data.extId === 'string' ? data.extId : undefined
    const targets = extId ? worldChannels.get(extId) : undefined
    if (targets) {
      for (const toWorld of targets) document.dispatchEvent(new MessageEvent(toWorld, { data: detail }))
      return
    }
    for (const set of worldChannels.values()) {
      for (const toWorld of set) document.dispatchEvent(new MessageEvent(toWorld, { data: detail }))
    }
  })

  const execute = (script: FrameUserScriptPayload): void => {
    void ensureWorld(script).then(() =>
      webFrame.executeJavaScriptInIsolatedWorld(script.worldNum, script.sources).catch((err) => {
        console.error(`[user-script ${script.scriptId}]`, err)
      })
    )
  }

  for (const script of scripts) {
    ensureWorld(script)
    const run = () => execute(script)
    if (script.runAt === 'document_start') {
      run()
    } else if (script.runAt === 'document_end') {
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run, { once: true })
      else run()
    } else {
      const whenIdle = () => (window.requestIdleCallback ?? setTimeout)(run)
      if (document.readyState === 'complete') whenIdle()
      else window.addEventListener('load', whenIdle, { once: true })
    }
  }
}

const isExtensionContext =
  process.type === 'service-worker' || (typeof location !== 'undefined' && location.href.startsWith('chrome-extension://'))

if (isExtensionContext) {
  const invoke: Invoke = (method, arg) => ipcRenderer.invoke(PAGE_IPC.userScripts, method, arg)
  const sendPort: SendPort = (payload) => ipcRenderer.send(PAGE_IPC.userScriptsPort, payload)
  const eventListeners = new Set<EventListener>()
  ipcRenderer.on(PAGE_IPC.userScriptsEvent, (_e, ev: Record<string, unknown>) => {
    for (const fn of [...eventListeners]) {
      try {
        fn(ev)
      } catch (err) {
        console.error('[user-scripts preload event]', err)
      }
    }
  })
  const subscribeEvents: SubscribeEvents = (fn) => {
    eventListeners.add(fn)
  }
  const initialAllowed =
    process.type === 'service-worker' ? null : Boolean(ipcRenderer.sendSync(PAGE_IPC.userScripts, 'isAllowedSync'))
  const bridgeKey = `__yarc_usb_${randomChannelToken()}`
  contextBridge.exposeInMainWorld(bridgeKey, { invoke, sendPort, subscribeEvents })
  contextBridge.executeInMainWorld({ func: installInExtensionWorld, args: [bridgeKey, initialAllowed] })
} else if (typeof window !== 'undefined' && typeof document !== 'undefined' && (location.protocol === 'http:' || location.protocol === 'https:')) {
  runUserScriptsInWebPage()
}
