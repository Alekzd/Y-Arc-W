import { app, shell } from 'electron'
import type { DefaultBrowserState } from '../../shared/types'

/** False where the user has to pick YARC themselves: Windows doesn't let apps claim the default. */
export function becomeDefaultBrowser(): boolean {
  if (process.platform === 'win32') {
    void shell.openExternal('ms-settings:defaultapps?registeredAppUser=YARC%20Work')
    return false
  }
  app.setAsDefaultProtocolClient('http')
  app.setAsDefaultProtocolClient('https')
  return true
}

/** macOS names the app with its `.app`; asked again whenever a window comes to the front, since the user can change it in System Settings. */
export function defaultBrowserState(): DefaultBrowserState {
  const name = app.getApplicationNameForProtocol('https://').replace(/\.app$/i, '')
  return { name, isYarc: name.toLowerCase() === app.getName().toLowerCase() }
}
