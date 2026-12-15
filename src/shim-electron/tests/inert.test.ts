// `inert.ts`: the layer that gives a member of `electron` what its row says where no file built it, over rows and
// modules a test supplies.

import { describe, expect, it } from 'vitest'
import { EventEmitter } from '../emitter.js'
import { refuse } from '../errors.js'
import { withRows, type ElectronFunctions } from '../inert.js'
import { createElectronRuntime, type ElectronModule } from '../runtime.js'
import type { ModuleFactory } from '../seams.js'
import type { SupportRow } from '../support-rows.js'
import { refusingProxy, notConsidered } from '../unimplemented.js'
import { FAKE_FACTORIES, fakeEnv, manualTasks } from './support/seam-fakes.js'

const row = (api: string, behaviour: SupportRow['behaviour'], more: Partial<SupportRow> = {}): SupportRow =>
  ({ api, kind: 'static', behaviour, note: `The note of \`${api}\`.`, report: 'a line', side: 'main', ...more })

function compose (modules: readonly ModuleFactory[], rows: readonly SupportRow[], functions: ElectronFunctions = []): ElectronModule {
  const runtime = createElectronRuntime(fakeEnv(manualTasks()), { ...FAKE_FACTORIES, modules: [withRows(modules, rows, functions)] })
  return runtime.require('electron') as ElectronModule
}

function thrown (run: () => unknown): { name?: string, reason?: string, api?: string, message?: string } {
  try { run() } catch (error) { return error as Record<string, string> }
  throw new Error('nothing was thrown')
}

describe('a row of a member no file built', () => {
  it('inert: the member does nothing and answers the row\'s value, a fresh one each call', () => {
    const tools = { built: () => 'built' }
    const electron = compose([() => ({ tools })], [
      row('tools.quiet', 'inert'),
      row('tools.count', 'inert', { returns: 0 }),
      row('tools.list', 'inert', { returns: [1, { two: 2 }] })
    ])
    expect([electron.tools.quiet(1, 2), electron.tools.count(), electron.tools.built()]).toEqual([undefined, 0, 'built'])
    expect(electron.tools.list()).toEqual([1, { two: 2 }])
    expect(electron.tools.list()).not.toBe(electron.tools.list())
    expect(electron.tools.quiet.name).toBe('quiet')
  })

  it('rejects: the member answers a promise that rejects, naming it and carrying the row\'s note', async () => {
    const electron = compose([() => ({ tools: {} })], [row('tools.fetchAll', 'rejects')])
    const answer = electron.tools.fetchAll()
    expect(answer).toBeInstanceOf(Promise)
    await expect(answer).rejects.toMatchObject({ name: 'ElectronShimError', reason: 'desktop-shell', api: 'tools.fetchAll', message: expect.stringContaining('The note of `tools.fetchAll`.') })
  })

  it('throws: the member throws by name when called, and reading it is safe', () => {
    const electron = compose([() => ({ tools: {} })], [row('tools.open', 'throws')])
    expect(typeof electron.tools.open).toBe('function')
    expect(thrown(() => electron.tools.open())).toMatchObject({ name: 'ElectronShimError', reason: 'desktop-shell', api: 'tools.open' })
    expect(thrown(() => electron.tools.open()).message).toContain('tools.open')
  })

  it('a member a file built always wins, whatever its row says', () => {
    const electron = compose([() => ({ tools: { open: () => 'really open', size: 3 } })], [row('tools.open', 'throws'), row('tools.size', 'inert', { returns: 0 })])
    expect([electron.tools.open(), electron.tools.size]).toEqual(['really open', 3])
  })

  it('the error says why in the row\'s words, without the note\'s own "throws" or "rejects"', async () => {
    const electron = compose([() => ({ tools: {} })], [
      row('tools.open', 'throws', { note: 'Throws an error that names it: a page cannot open a folder.' }),
      row('tools.load', 'rejects', { note: 'Reject with an error that names the function.' })
    ])
    expect(thrown(() => electron.tools.open()).message).toBe('tools.open is not supported in an Orivon tab: a page cannot open a folder.')
    await expect(electron.tools.load()).rejects.toThrow('tools.load is not supported in an Orivon tab.')
  })

  it('an object that refuses unknown members itself keeps a refusal that gives a reason of its own, and takes the row\'s where it only says nobody considered the member', () => {
    const own = refusingProxy({}, (member) => member === 'openPath' ? refuse('tools.openPath', 'ambient-fs', 'tools.openPath reaches a host path') : notConsidered(`tools.${member}`))
    const electron = compose([() => ({ tools: own })], [row('tools.openPath', 'throws'), row('tools.open', 'throws'), row('tools.load', 'rejects')])
    expect(thrown(() => electron.tools.openPath())).toMatchObject({ reason: 'ambient-fs', api: 'tools.openPath' })
    expect(thrown(() => electron.tools.open())).toMatchObject({ reason: 'desktop-shell', api: 'tools.open' })
    return expect(electron.tools.load()).rejects.toMatchObject({ reason: 'desktop-shell', api: 'tools.load' })
  })

  it('a works, partial or different row installs nothing', () => {
    const electron = compose([() => ({ tools: {} })], [row('tools.a', 'works'), row('tools.b', 'partial'), row('tools.c', 'different')])
    expect(Object.keys(electron.tools)).toEqual([])
  })
})

describe('where a row\'s member is installed', () => {
  it('a static row of a class on the class, an instance row on its prototype', () => {
    class Panel { real (): string { return 'real' } }
    const electron = compose([() => ({ Panel })], [
      row('Panel.fromId', 'inert', { returns: null }),
      row('Panel.hide', 'inert', { kind: 'instance' }),
      row('Panel.real', 'throws', { kind: 'instance' })
    ])
    const panel = new electron.Panel()
    expect([electron.Panel.fromId(1), panel.hide(), panel.real()]).toEqual([null, undefined, 'real'])
    expect([Object.hasOwn(Panel.prototype, 'hide'), Object.keys(panel)]).toEqual([true, []])
  })

  it('the rows of what the parts give: app, BrowserWindow and a webContents', () => {
    const electron = compose([], [
      row('app.setDesktopName', 'inert'),
      row('BrowserWindow.maximize', 'inert', { kind: 'instance' }),
      row('webContents.setAudioMuted', 'inert', { kind: 'instance' }),
      row('webContents.isAudioMuted', 'inert', { kind: 'instance', returns: false })
    ])
    const window = new electron.BrowserWindow()
    expect([electron.app.setDesktopName('x'), window.maximize(), window.webContents.setAudioMuted(true), window.webContents.isAudioMuted()])
      .toEqual([undefined, undefined, undefined, false])
  })

  it('an instance row of session on a default session that is a plain object, and a dotted member on the object the path names, made when nothing built it', async () => {
    const defaultSession = { cookies: new EventEmitter() }
    const electron = compose([() => ({ session: { defaultSession } })], [
      row('session.cookies.set', 'rejects', { kind: 'instance' }),
      row('session.webRequest.onBeforeRequest', 'inert', { kind: 'instance' }),
      row('session.isPersistent', 'inert', { kind: 'instance', returns: true })
    ])
    await expect(electron.session.defaultSession.cookies.set({})).rejects.toMatchObject({ api: 'session.cookies.set' })
    expect(electron.session.defaultSession.webRequest.onBeforeRequest(() => {})).toBeUndefined()
    expect(electron.session.defaultSession.isPersistent()).toBe(true)
  })

  it('an instance row of session on the prototype every session of the module shares, a dotted member on the default session\'s own object', () => {
    class Session extends EventEmitter { readonly cookies = new EventEmitter() }
    const defaultSession = new Session()
    const electron = compose([() => ({ session: { defaultSession, fromPartition: () => new Session() } })], [
      row('session.setPermissionCheckHandler', 'inert', { kind: 'instance' }),
      row('session.cookies.flushStore', 'rejects', { kind: 'instance' })
    ])
    const partition = electron.session.fromPartition('other')
    expect([Object.hasOwn(Session.prototype, 'setPermissionCheckHandler'), partition.setPermissionCheckHandler(() => false)]).toEqual([true, undefined])
    expect([typeof (defaultSession.cookies as unknown as Record<string, unknown>).flushStore, 'flushStore' in partition.cookies, 'cookies' in Session.prototype]).toEqual(['function', false, false])
  })
})

describe('an export no file builds and a row names a member of', () => {
  it('is made from its rows: the named members do as their rows say, any other throws by name', () => {
    const electron = compose([], [row('crashReporter.start', 'inert'), row('crashReporter.getUploadedReports', 'inert', { returns: [] })])
    expect([electron.crashReporter.start({ submitURL: 'https://example.com' }), electron.crashReporter.getUploadedReports()]).toEqual([undefined, []])
    expect(thrown(() => electron.crashReporter.somethingElse())).toMatchObject({ name: 'ElectronShimError', reason: 'unimplemented', api: 'crashReporter.somethingElse' })
  })

  it('is an emitter when a row names its `on`: a listener for any event is kept, and none is ever called', () => {
    const electron = compose([], [row('powerMonitor.on', 'partial', { events: [] }), row('powerMonitor.isOnBatteryPower', 'inert', { returns: false })])
    const heard: string[] = []
    expect(electron.powerMonitor.on('suspend', () => { heard.push('suspend') })).toBe(electron.powerMonitor)
    expect([electron.powerMonitor.listenerCount('suspend'), electron.powerMonitor.isOnBatteryPower(), heard]).toEqual([1, false, []])
  })

  it('a row of the export itself that says anything but throws builds nothing: the stand-in stays', () => {
    const electron = compose([], [row('WebContentsView', 'different'), row('systemPreferences', 'inert')])
    expect(thrown(() => new electron.WebContentsView())).toMatchObject({ name: 'ElectronShimError', reason: 'unimplemented', api: 'WebContentsView' })
    expect(thrown(() => electron.systemPreferences.getColor('window'))).toMatchObject({ reason: 'unimplemented', api: 'systemPreferences.getColor' })
  })
})

describe('an export no file builds whose own row says it throws', () => {
  const rows = [
    row('systemPreferences', 'throws', { note: 'Throws an error that names the function: a page cannot ask the system.' }),
    row('WebContentsView', 'throws')
  ]

  it('is an object where Electron\'s is one, and every function of it throws by name, saying why in the row\'s words', () => {
    const electron = compose([], rows)
    expect([typeof electron.systemPreferences, typeof electron.systemPreferences.getColor]).toEqual(['object', 'function'])
    expect(thrown(() => electron.systemPreferences.getColor('window'))).toMatchObject({
      name: 'ElectronShimError',
      reason: 'desktop-shell',
      api: 'systemPreferences.getColor',
      message: 'systemPreferences.getColor is not supported in an Orivon tab: a page cannot ask the system.'
    })
  })

  it('is a function where Electron\'s is a class: constructing it throws by name, and so does a function read off it', () => {
    const electron = compose([], rows)
    expect(typeof electron.WebContentsView).toBe('function')
    expect(thrown(() => new electron.WebContentsView())).toMatchObject({ name: 'ElectronShimError', reason: 'desktop-shell', api: 'WebContentsView' })
    expect(thrown(() => electron.WebContentsView.fromId(1))).toMatchObject({ reason: 'desktop-shell', api: 'WebContentsView.fromId' })
  })

  it('stays as it was built where a file builds the export, or a row names a member of it', () => {
    const electron = compose([() => ({ systemPreferences: { getColor: () => 'red' } })], [...rows, row('WebContentsView.fromId', 'inert', { returns: null })])
    expect([electron.systemPreferences.getColor('window'), electron.WebContentsView.fromId(1)]).toEqual(['red', null])
  })
})

describe('a function of Electron no row names', () => {
  const functions: ElectronFunctions = [
    { owner: 'app', kind: 'static', names: 'getFileIcon* showEmojiPanel isReady' },
    { owner: 'BrowserWindow', kind: 'instance', names: 'capturePage* previewFile show' },
    { owner: 'tools', kind: 'static', names: 'load* open' }
  ]

  it('rejects by name where Electron answers a promise, and otherwise throws by name when called', async () => {
    const electron = compose([() => ({ tools: {} })], [], functions)
    await expect(electron.app.getFileIcon('/x')).rejects.toMatchObject({ name: 'ElectronShimError', reason: 'unimplemented', api: 'app.getFileIcon' })
    expect(thrown(() => electron.app.showEmojiPanel())).toMatchObject({ name: 'ElectronShimError', reason: 'unimplemented', api: 'app.showEmojiPanel' })
    const window = new electron.BrowserWindow()
    await expect(window.capturePage()).rejects.toMatchObject({ api: 'BrowserWindow.capturePage' })
    expect(thrown(() => window.previewFile('/x'))).toMatchObject({ api: 'BrowserWindow.previewFile' })
    await expect(electron.tools.load()).rejects.toMatchObject({ api: 'tools.load' })
    expect(thrown(() => electron.tools.open())).toMatchObject({ api: 'tools.open' })
  })

  it('leaves a member that is built, and one a row gives', () => {
    const electron = compose([() => ({ tools: {} })], [row('tools.open', 'inert', { returns: 'kept' })], functions)
    expect([electron.app.isReady(), electron.tools.open()]).toEqual([false, 'kept'])
  })

  it('a name that is neither a row\'s nor Electron\'s reads undefined on an object that is not a stand-in', () => {
    const electron = compose([() => ({ tools: {} })], [], functions)
    expect([electron.tools.neverHeardOf, new electron.BrowserWindow().neverHeardOf]).toEqual([undefined, undefined])
  })
})
