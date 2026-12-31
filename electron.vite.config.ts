import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

/** What's New: release CI writes build/changelog.json (scripts/changelog.mjs); other builds have none. */
const changelogFile = resolve('build/changelog.json')
const changelog = existsSync(changelogFile) ? JSON.parse(readFileSync(changelogFile, 'utf8')) : {}

export default defineConfig({
  main: {
    // The Google secret comes from release CI's environment, not git (docs/history-sync.md).
    define: { __CHANGELOG__: JSON.stringify(changelog), __GOOGLE_CLIENT_SECRET__: JSON.stringify(process.env.GOOGLE_CLIENT_SECRET ?? '') },
    build: {
      minify: true,
      // Bundled so only the code we use ships; the rest stay in node_modules.
      externalizeDeps: { exclude: ['tldts-experimental', '@ghostery/adblocker-electron'] },
      rollupOptions: { input: { index: resolve('src/main/index.ts'), 'adblock-build': resolve('src/main/net/adblock-build.ts') } }
    }
  },
  preload: {
    build: {
      // Sandboxed preloads can only require('electron'): bundle the rest, and no chunk shared between them.
      isolatedEntries: true,
      minify: true,
      externalizeDeps: { exclude: ['electron-chrome-extensions'] },
      rollupOptions: { input: { ui: resolve('src/preload/ui.ts'), 'adblock-scriptlets': resolve('src/preload/adblock-scriptlets.ts'), 'extension-browser': resolve('src/preload/extension-browser.ts'), 'extension-dnr': resolve('src/preload/extension-dnr.ts'), 'extension-user-scripts': resolve('src/preload/extension-user-scripts.ts'), 'swipe-nav': resolve('src/preload/swipe-nav.ts'), bends: resolve('src/preload/bends.ts') } }
    }
  },
  renderer: {
    root: 'src/renderer',
    plugins: [react()],
    build: {
      minify: true,
      rollupOptions: {
        input: {
          index: resolve('src/renderer/index.html'),
          overlay: resolve('src/renderer/overlay.html'),
          little: resolve('src/renderer/little.html'),
          prompt: resolve('src/renderer/prompt.html'),
          float: resolve('src/renderer/float.html'),
          canvas: resolve('src/renderer/canvas.html'),
          work: resolve('src/renderer/work.html'),
          'agent-bar': resolve('src/renderer/agent-bar.html'),
          practice: resolve('src/renderer/practice.html'),
          downloads: resolve('src/renderer/downloads.html'),
          'download-toast': resolve('src/renderer/download-toast.html'),
          'external-prompt': resolve('src/renderer/external-prompt.html')
        }
      }
    }
  }
})
