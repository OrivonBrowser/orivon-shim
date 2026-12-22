// A `data:` page tells the tab its title, so `webContents` raises `page-title-updated` for a change the tab cannot see.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_GLOBAL } from '../seams.js'
import { until, type HeldPage } from './support/held-page.js'
import { openTab, type Site } from './support/hidden-page.js'
import { CONFIG, openIsolatedFrames } from './support/isolated-frame.js'

const opened: HeldPage[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const each of opened.splice(0)) await each.close() })

describe('page-title-updated of a data: page', () => {
  it('fires once for a title main changes, on the window too, is what getTitle answers, and not after close', async () => {
    const address = JSON.stringify(`data:text/html,${encodeURIComponent('<html><head><title>Loaded</title></head><body></body></html>')}`)
    const code = `(() => { const { app, BrowserWindow } = ${RUNTIME_GLOBAL}.runtime.require('electron'); app.whenReady().then(async () => {
      new BrowserWindow(); const bar = new BrowserWindow(); bar.on('page-title-updated', (_event, title) => log('window ' + title)); await bar.loadURL(${address})
      await new Promise((resolve) => setTimeout(resolve, 50))
      log('named ' + bar.getTitle())
      bar.webContents.on('page-title-updated', (_event, title, explicit) => log('title ' + title + ' ' + explicit))
      await bar.webContents.executeJavaScript('document.title = "Changed"')
      await new Promise((resolve) => setTimeout(resolve, 50))
      log('now ' + bar.webContents.getTitle())
      bar.close()
      await new Promise((resolve) => setTimeout(resolve, 50))
      log('ready') }) })()`
    const site: Site = { config: CONFIG, files: { 'orivon-electron/main.js': code }, log: [], pages: opened }
    await openTab(site, '<!doctype html><html><head></head><body></body></html>', (held) => { openIsolatedFrames(held, opened) })
    await until('main', () => site.log.includes('ready'))
    expect(site.log.filter((line) => line !== 'ready')).toEqual(['window Loaded', 'named Loaded', 'window Changed', 'title Changed true', 'now Changed'])
  })
})
