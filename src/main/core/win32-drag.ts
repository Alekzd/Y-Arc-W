import { createRequire } from 'node:module'
import { screen, type BrowserWindow } from 'electron'

export const WM_SYSCOMMAND = 0x0112
export const SC_DRAGMOVE = 0xf012 // SC_MOVE (0xF010) | HTCAPTION (0x0002) — matches Chromium HWNDMessageHandler::RunMoveLoop
export const WM_ENTERSIZEMOVE = 0x0231
export const WM_EXITSIZEMOVE = 0x0232
const VK_LBUTTON = 0x01
const VK_RBUTTON = 0x02
const SM_SWAPBUTTON = 23

interface User32Api {
  GetAsyncKeyState(vKey: number): number
  GetSystemMetrics(nIndex: number): number
  ReleaseCapture(): number
  PostMessageW(hWnd: bigint, msg: number, wParam: number, lParam: number): number
}

let cachedUser32: User32Api | null | undefined

/** Packs signed 16-bit screen pixel coordinates into a Win32 LPARAM (MAKELPARAM). */
export function packWin32LParam(x: number, y: number): number {
  const low = Math.round(x) & 0xffff
  const high = Math.round(y) & 0xffff
  return (((high << 16) | low) >>> 0)
}

function loadUser32(): User32Api | null {
  if (cachedUser32 !== undefined) return cachedUser32
  if (process.platform !== 'win32') {
    cachedUser32 = null
    return null
  }
  try {
    const req = createRequire(import.meta.url)
    const koffi = req('koffi') as {
      load(lib: string): {
        func(signature: string): (...args: never[]) => unknown
      }
    }
    const user32 = koffi.load('user32.dll')
    cachedUser32 = {
      GetAsyncKeyState: user32.func('short __stdcall GetAsyncKeyState(int vKey)') as User32Api['GetAsyncKeyState'],
      GetSystemMetrics: user32.func('int __stdcall GetSystemMetrics(int nIndex)') as User32Api['GetSystemMetrics'],
      ReleaseCapture: user32.func('int __stdcall ReleaseCapture()') as User32Api['ReleaseCapture'],
      PostMessageW: user32.func(
        'int __stdcall PostMessageW(uintptr_t hWnd, uint32_t Msg, uintptr_t wParam, uintptr_t lParam)'
      ) as User32Api['PostMessageW']
    }
  } catch {
    cachedUser32 = null
  }
  return cachedUser32
}

/**
 * Hands off a blank-zone drag on Windows to the native OS DWM move loop (`WM_SYSCOMMAND` + `SC_MOVE | HTCAPTION`).
 * Matches Chromium's `HWNDMessageHandler::RunMoveLoop()` so Chromium does not defer the drag waiting for `WM_NCMOUSEMOVE`
 * (which never fires over `-webkit-app-region: no-drag` / `HTCLIENT` pixels).
 * Enables full native Windows Aero Snap, Snap Layouts, and multi-monitor DPI handling while keeping DOM contextmenu + HTML5 DnD intact.
 * Returns `false` when the physical primary mouse button is not pressed (e.g., synthetic Playwright mouse events) so JS fallback runs cleanly.
 */
export function startNativeWindowsDrag(win: BrowserWindow): boolean {
  if (process.platform !== 'win32' || win.isDestroyed()) return false
  const api = loadUser32()
  if (!api) return false

  const primaryKey = api.GetSystemMetrics(SM_SWAPBUTTON) ? VK_RBUTTON : VK_LBUTTON
  if ((api.GetAsyncKeyState(primaryKey) & 0x8000) === 0) return false

  const handle = win.getNativeWindowHandle()
  if (handle.length < 4) return false
  const hwnd = handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0))
  if (hwnd === 0n) return false

  const physical = screen.dipToScreenPoint(screen.getCursorScreenPoint())
  const lParam = packWin32LParam(physical.x, physical.y)
  api.ReleaseCapture()
  return api.PostMessageW(hwnd, WM_SYSCOMMAND, SC_DRAGMOVE, lParam) !== 0
}
