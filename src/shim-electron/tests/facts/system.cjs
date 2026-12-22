// What the small modules answer on this platform: safeStorage's fixed-key bytes and messages, shell's refusals,
// nativeTheme.themeSource seen from a page, powerMonitor's idle answers, getGPUInfo and webFrame's usage, and
// contextBridge.executeInMainWorld. Nothing here opens a program or plays a sound.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

// The fixed key of a Linux desktop with no keyring is chosen at launch, so a second Electron is started with it.
const BASIC = `
  const fs = require('node:fs')
  const { app, safeStorage } = require('electron')
  app.commandLine.appendSwitch('password-store', 'basic')
  app.whenReady().then(() => {
    const thrown = (run) => { try { return { value: run() } } catch (error) { return { threw: error.message } } }
    const before = safeStorage.isEncryptionAvailable()
    safeStorage.setUsePlainTextEncryption(true)
    fs.writeFileSync(process.argv.at(-1), JSON.stringify({
      before,
      after: safeStorage.isEncryptionAvailable(),
      backend: safeStorage.getSelectedStorageBackend(),
      text: thrown(() => safeStorage.encryptString('a secret é').toString('base64')),
      empty: thrown(() => safeStorage.encryptString('').toString('base64')),
      back: thrown(() => safeStorage.decryptString(safeStorage.encryptString('a secret é'))),
      notEncrypted: thrown(() => safeStorage.decryptString(Buffer.from('plain'))),
      notBuffer: thrown(() => safeStorage.decryptString('v10'))
    }))
    app.exit(0)
  })
`

module.exports = async ({ app, safeStorage, shell, nativeTheme, powerMonitor, screen }, tools) => {
  const thrown = (run) => { try { return { value: run() } } catch (error) { return { threw: error.message } } }
  const rejected = async (run) => { try { return { value: await run() } } catch (error) { return { rejected: error.message } } }

  const basic = (() => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'facts-basic-'))
    const main = path.join(scratch, 'main.js')
    const out = path.join(scratch, 'out.json')
    fs.writeFileSync(main, BASIC)
    spawnSync(process.execPath, [`--user-data-dir=${path.join(scratch, 'profile')}`, main, out], { timeout: 30_000 })
    const answered = JSON.parse(fs.readFileSync(out, 'utf8'))
    fs.rmSync(scratch, { recursive: true, force: true })
    return answered
  })()

  const storage = { before: safeStorage.isEncryptionAvailable(), backend: safeStorage.getSelectedStorageBackend() }
  safeStorage.setUsePlainTextEncryption(true)
  storage.after = safeStorage.isEncryptionAvailable()
  storage.plain = thrown(() => safeStorage.encryptString('a secret é').toString('base64'))
  storage.empty = thrown(() => safeStorage.encryptString('').toString('base64'))
  storage.notEncrypted = thrown(() => safeStorage.decryptString(Buffer.from('plain')))
  storage.emptyBytes = thrown(() => safeStorage.decryptString(Buffer.alloc(0)))
  storage.notBuffer = thrown(() => safeStorage.decryptString('v10'))

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'facts-system-'))
  const preload = path.join(dir, 'preload.js')
  fs.writeFileSync(preload, `
    const { contextBridge, webFrame } = require('electron')
    window.addEventListener('DOMContentLoaded', () => {
      const out = {}
      out.main = contextBridge.executeInMainWorld({ func: (a, b) => [typeof require, a.n + b, document.title], args: [{ n: 1 }, 2] })
      out.noArgs = contextBridge.executeInMainWorld({ func: () => 7 })
      try { const n = 3; out.closure = contextBridge.executeInMainWorld({ func: () => n }) } catch (error) { out.closure = 'threw ' + error.name }
      out.usage = Object.keys(webFrame.getResourceUsage())
      out.usageEntry = Object.keys(webFrame.getResourceUsage().images)
      out.cleared = String(webFrame.clearCache())
      out.provider = String(webFrame.setSpellCheckProvider('en-US', { spellCheck: (words, done) => done([]) }))
      document.title = JSON.stringify(out)
    })
  `)
  const window = await tools.page('<!doctype html><title>fact</title>', { preload, sandbox: true })
  await tools.wait(300)
  const renderer = JSON.parse(window.webContents.getTitle())
  fs.rmSync(dir, { recursive: true, force: true })

  const dark = () => window.webContents.executeJavaScript("matchMedia('(prefers-color-scheme: dark)').matches")
  const theme = { system: [nativeTheme.themeSource, nativeTheme.shouldUseDarkColors, await dark()], updated: 0 }
  nativeTheme.on('updated', () => { theme.updated++ })
  nativeTheme.themeSource = 'dark'
  await tools.wait(200)
  theme.dark = [nativeTheme.shouldUseDarkColors, await dark(), theme.updated]
  nativeTheme.themeSource = 'system'
  theme.invalid = thrown(() => { nativeTheme.themeSource = 'sepia' })

  const gpu = async (kind) => {
    const info = await rejected(() => app.getGPUInfo(kind))
    return info.rejected === undefined ? { keys: Object.keys(info.value).sort(), device: Object.keys(info.value.gpuDevice?.[0] ?? {}).sort() } : info
  }

  return {
    basic,
    storage,
    openPathMissing: await shell.openPath(path.join(os.tmpdir(), 'orivon-facts-no-such-file')),
    openExternalBad: await rejected(() => shell.openExternal('not a url')),
    trashMissing: await rejected(() => shell.trashItem(path.join(os.tmpdir(), 'orivon-facts-no-such-file'))),
    renderer,
    theme,
    idle: { time: typeof powerMonitor.getSystemIdleTime(), state: powerMonitor.getSystemIdleState(3600), zero: thrown(() => powerMonitor.getSystemIdleState(0)), battery: typeof powerMonitor.isOnBatteryPower(), thermal: thrown(() => powerMonitor.getCurrentThermalState?.()) },
    screenPoint: screen.screenToDipPoint({ x: 3, y: 4 }),
    gpuBasic: await gpu('basic'),
    gpuComplete: await gpu('complete'),
    gpuBad: await rejected(() => app.getGPUInfo('all'))
  }
}
