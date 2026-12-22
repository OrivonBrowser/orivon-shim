// `clone`, `forcefullyCrashRenderer`, `isCrashed` and device emulation of a `webContents`. Electron 44 answers a clone
// that is a new `WebContents` at the same address with the same two history entries, throws `Insufficient number of
// arguments.` for `enableDeviceEmulation()`, and documents `render-process-gone` with reason `killed`.

import { describe, expect, it } from 'vitest'
import { addContentsLife, type LifeDeps } from '../contents-life.js'
import { EventEmitter } from '../emitter.js'

function make (options: { killable: boolean }) {
  const events: unknown[] = []
  const loads: string[] = []
  let page: { document?: unknown } | undefined = {}
  let reloads = 0
  class Contents extends EventEmitter {
    address = 'app://a/two'
    navigationHistory: any = { getAllEntries: () => [{ url: 'app://a/', title: 'one' }, { url: 'app://a/two', title: 'two' }], getActiveIndex: () => 1 }
    getURL (): string { return this.address }
    async loadURL (url: string): Promise<void> { loads.push(url); this.address = url; page = {} }
    reload (): void { reloads++ }
  }
  const app = new EventEmitter()
  app.on('render-process-gone', (_event: unknown, _contents: unknown, details: { reason: string }) => { events.push(['app', details.reason]) })
  class View { webContents = new Contents() }
  const deps: LifeDeps = {
    electron: () => ({ app, WebContentsView: View }),
    realmOf: () => page,
    drop: () => { if (options.killable) page = undefined; return options.killable },
    task: (run) => { run() },
    report: (error) => { throw error }
  }
  addContentsLife(Contents.prototype as unknown as Record<string, any>, () => deps)
  const contents = new Contents() as any
  contents.on('render-process-gone', (_event: unknown, details: { reason: string }) => { events.push(['gone', details.reason]) })
  return { contents, events, loads, reloads: () => reloads }
}

describe('forcefullyCrashRenderer', () => {
  it('ends the page, says so on the contents and on app, and reload loads the address anew', () => {
    const { contents, events, loads, reloads } = make({ killable: true })
    expect(contents.isCrashed()).toBe(false)
    contents.forcefullyCrashRenderer()
    contents.forcefullyCrashRenderer()
    expect(contents.isCrashed()).toBe(true)
    expect(events).toEqual([['gone', 'killed'], ['app', 'killed']])
    contents.reload()
    expect([contents.isCrashed(), loads, reloads()]).toEqual([false, ['app://a/two'], 0])
  })

  it('reloads a page that could only be hidden as it reloads any other', () => {
    const { contents, loads, reloads } = make({ killable: false })
    contents.forcefullyCrashRenderer()
    contents.reload()
    expect([contents.isCrashed(), loads, reloads()]).toEqual([false, [], 1])
  })
})

describe('clone', () => {
  it('answers another contents at the same address with the same history, moved apart from the first', () => {
    const { contents, loads } = make({ killable: true })
    const copy = contents.clone()
    expect(copy).not.toBe(contents)
    expect([loads, copy.navigationHistory.length(), copy.navigationHistory.getActiveIndex(), copy.canGoBack(), copy.canGoForward()])
      .toEqual([['app://a/two'], 2, 1, true, false])
    copy.goBack()
    expect([loads[1], copy.navigationHistory.getActiveIndex(), contents.navigationHistory.getActiveIndex()]).toEqual(['app://a/', 0, 1])
  })
})

describe('enableDeviceEmulation', () => {
  it('refuses a call with no parameters', () => {
    const { contents } = make({ killable: true })
    expect(() => contents.enableDeviceEmulation()).toThrow('Insufficient number of arguments.')
    contents.enableDeviceEmulation({})
    contents.disableDeviceEmulation()
  })
})
