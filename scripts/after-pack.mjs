// electron-builder's afterPack hook (electron-builder.yml): prunes unused Chromium locales and
// non-Windows koffi binaries, then flips Electron fuses in the packaged binary before signing.
// Not with the `electronFuses` option because the fuses differ per platform: cookie encryption
// must stay off on macOS (docs/electron-notes.md section 8).
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { FuseV1Options, FuseVersion } from '@electron/fuses'

const KEEP_PAK_LOCALES = new Set(['en-US.pak', 'vi.pak'])
const KEEP_MAC_LOCALES = new Set(['en.lproj', 'en_US.lproj', 'vi.lproj'])

async function findMacAppDir(appOutDir, packager) {
  const productFilename = packager?.appInfo?.productFilename
  if (productFilename) return join(appOutDir, `${productFilename}.app`)
  try {
    const entries = await readdir(appOutDir)
    const app = entries.find((name) => name.endsWith('.app'))
    return app ? join(appOutDir, app) : null
  } catch {
    return null
  }
}

async function pruneLocales(appOutDir, mac, appBundleDir) {
  if (mac) {
    if (!appBundleDir) return
    const resourcesDir = join(appBundleDir, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Resources')
    try {
      const entries = await readdir(resourcesDir)
      await Promise.all(
        entries
          .filter((name) => name.endsWith('.lproj') && !KEEP_MAC_LOCALES.has(name))
          .map((name) => rm(join(resourcesDir, name), { recursive: true, force: true }))
      )
    } catch {
      // Missing Resources dir must not fail packaging
    }
    return
  }

  const localesDir = join(appOutDir, 'locales')
  try {
    const entries = await readdir(localesDir)
    await Promise.all(
      entries
        .filter((name) => name.endsWith('.pak') && !KEEP_PAK_LOCALES.has(name))
        .map((name) => rm(join(localesDir, name), { force: true }))
    )
  } catch {
    // Missing locales dir must not fail packaging
  }
}

async function pruneNonWindowsKoffi(appOutDir, mac, appBundleDir) {
  const resourcesDir = mac ? (appBundleDir ? join(appBundleDir, 'Contents', 'Resources') : null) : join(appOutDir, 'resources')
  if (!resourcesDir) return
  const unpackedModules = join(resourcesDir, 'app.asar.unpacked', 'node_modules')

  try {
    await rm(join(unpackedModules, 'koffi'), { recursive: true, force: true })
  } catch {
    // Ignore missing koffi dir
  }

  const koromixDir = join(unpackedModules, '@koromix')
  try {
    const entries = await readdir(koromixDir)
    await Promise.all(
      entries
        .filter((name) => name.startsWith('koffi-'))
        .map((name) => rm(join(koromixDir, name), { recursive: true, force: true }))
    )
    const remaining = await readdir(koromixDir)
    if (remaining.length === 0) {
      await rm(koromixDir, { recursive: true, force: true })
    }
  } catch {
    // Ignore missing @koromix dir
  }
}

export default async function afterPack(context) {
  const mac = context.electronPlatformName === 'darwin'
  const appBundleDir = mac ? await findMacAppDir(context.appOutDir, context.packager) : null

  await pruneLocales(context.appOutDir, mac, appBundleDir)
  if (context.electronPlatformName !== 'win32') {
    await pruneNonWindowsKoffi(context.appOutDir, mac, appBundleDir)
  }

  await context.packager.addElectronFuses(context, {
    version: FuseVersion.V1,
    // The binary can't be used as a plain Node or be debugged from outside: another program could
    // otherwise run its own code as YARC, with YARC's camera and microphone permissions.
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    // file:// pages get no more than in Chrome (YARC's own UI comes from yarc://ui, ui-origin.ts).
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    // The app's code only comes from app.asar, and on macOS app.asar must match the hash in Info.plist.
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: mac,
    // Encrypt cookies like Chrome: a DPAPI-protected key on Windows, the Secret Service/kwallet on
    // Linux. On macOS the key would sit in the login keychain, and without an Apple Developer ID
    // every update would ask for the login password before the browser can read its cookies.
    [FuseV1Options.EnableCookieEncryption]: !mac
  })
}
