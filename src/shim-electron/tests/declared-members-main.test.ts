// The members Electron declares on the session, the `webContents`, `app`, the frames and their neighbours, each there
// with the kind Electron has on Linux; and what the properties and frame members built over them do.

import { describe, expect, it } from 'vitest'
import { realPage } from './support/real-page.js'

const words = (text: string): string[] => text.split(' ')

async function composed (): Promise<{ electron: any, contents: any }> {
  const { electron } = realPage() as unknown as { electron: any }
  await electron.app.whenReady()
  return { electron, contents: electron.webContents.getAllWebContents()[0] }
}

function kinds (holder: any, expected: Record<string, string>): string[] {
  const wrong: string[] = []
  for (const [kind, names] of Object.entries(expected)) {
    for (const name of words(names)) {
      const value = holder[name]
      const found = value === null ? 'null' : typeof value
      if (found !== kind || !(name in holder)) wrong.push(`${name} is ${found}, not ${kind}`)
    }
  }
  return wrong
}

describe('the declared members of the main classes', () => {
  it('app, commandLine and the clipboard', async () => {
    const { electron } = await composed()
    expect(kinds(electron.app, { boolean: 'accessibilitySupportEnabled', object: 'applicationMenu commandLine', undefined: 'runningUnderARM64Translation toastActivatorCLSID' })).toEqual([])
    expect(kinds(electron.app.commandLine, { function: 'appendArgument appendSwitch getSwitchValue hasSwitch removeSwitch' })).toEqual([])
    expect(kinds(electron.clipboard, { object: 'selection' })).toEqual([])
  })

  it('a session and what it holds', async () => {
    const { electron } = await composed()
    const session = electron.session.defaultSession
    expect(kinds(session, {
      function: 'addWordToSpellCheckerDictionary allowNTLMCredentialsForDomains createInterruptedDownload disableNetworkEmulation enableNetworkEmulation ' +
        'getPreloads getPreloadScripts isSpellCheckerEnabled registerPreloadScript removeWordFromSpellCheckerDictionary setCodeCachePath setPreloads ' +
        'setSpellCheckerDictionaryDownloadURL setSSLConfig unregisterPreloadScript',
      object: 'availableSpellCheckerLanguages netLog serviceWorkers cookies extensions',
      boolean: 'spellCheckerEnabled'
    })).toEqual([])
    expect(kinds(session.cookies, { function: 'flushStore get remove set on' })).toEqual([])
    expect(kinds(session.serviceWorkers, { function: 'getAllRunning getFromVersionID getInfoFromVersionID getWorkerFromVersionID startWorkerForScope on' })).toEqual([])
    expect(kinds(session.extensions, { function: 'getAllExtensions getExtension loadExtension removeExtension on' })).toEqual([])
    expect(kinds(electron.protocol, { function: 'getSource registerSource' })).toEqual([])
  })

  it('a webContents, its debugger and history, and the module', async () => {
    const { electron, contents } = await composed()
    expect(kinds(contents, {
      boolean: 'audioMuted backgroundThrottling caretBrowsingEnabled',
      number: 'frameRate zoomFactor zoomLevel',
      string: 'userAgent zoomMode',
      null: 'devToolsWebContents focusedFrame hostWebContents opener',
      object: 'debugger navigationHistory'
    })).toEqual([])
    expect(kinds(contents.debugger, { function: 'attach detach isAttached sendCommand on' })).toEqual([])
    expect(kinds(contents.navigationHistory, { function: 'canGoBack canGoForward canGoToOffset clear getActiveIndex getAllEntries getEntryAtIndex goBack goForward goToIndex goToOffset length removeEntryAtIndex restore' })).toEqual([])
    expect(kinds(electron.webContents, { function: 'fromDevToolsTargetId fromFrame' })).toEqual([])
  })

  it('webFrame and webFrameMain', async () => {
    const { electron, contents } = await composed()
    expect(kinds(electron.webFrame, {
      function: 'findFrameByName findFrameByRoutingId findFrameByToken getFrameForSelector getWordSuggestions insertText isWordMisspelled setIsolatedWorldInfo',
      null: 'firstChild nextSibling opener parent',
      number: 'routingId',
      string: 'frameToken',
      object: 'top'
    })).toEqual([])
    expect(kinds(contents.mainFrame, {
      function: 'collectJavaScriptCallStack copyVideoFrameAt executeJavaScript isDestroyed postMessage printToPDF reload saveVideoFrameAs send',
      boolean: 'detached',
      object: 'frames framesInSubtree ipc top',
      string: 'frameToken name origin url visibilityState',
      number: 'frameTreeNodeId osProcessId processId routingId',
      null: 'parent'
    })).toEqual([])
  })
})

describe('the properties and members built over them', () => {
  it('a property reads what its method set and the other way round', async () => {
    const { contents } = await composed()
    contents.userAgent = 'Other/1.0'
    expect(contents.getUserAgent()).toBe('Other/1.0')
    contents.setAudioMuted(true)
    expect(contents.audioMuted).toBe(true)
    contents.zoomMode = 'manual'
    expect(contents.getZoomMode()).toBe('manual')
    contents.caretBrowsingEnabled = true
    expect(contents.isCaretBrowsingEnabled()).toBe(true)
  })

  it('webContents is found by its frame and by its target id', async () => {
    const { electron, contents } = await composed()
    expect(electron.webContents.fromFrame(contents.mainFrame)).toBe(contents)
    expect(electron.webContents.fromDevToolsTargetId(contents.getOrCreateDevToolsTargetId())).toBe(contents)
    expect(electron.webContents.fromDevToolsTargetId('none')).toBeUndefined()
  })

  it('the spell checker of a session keeps its words and its switch', async () => {
    const { electron } = await composed()
    const session = electron.session.defaultSession
    expect(session.addWordToSpellCheckerDictionary('orivon')).toBe(true)
    expect(session.addWordToSpellCheckerDictionary('orivon')).toBe(false)
    expect(await session.listWordsInSpellCheckerDictionary()).toEqual(['orivon'])
    expect(session.removeWordFromSpellCheckerDictionary('orivon')).toBe(true)
    expect(electron.session.fromPartition('in-memory').addWordToSpellCheckerDictionary('a')).toBe(false)
    session.spellCheckerEnabled = false
    expect(session.isSpellCheckerEnabled()).toBe(false)
    expect(() => session.setCodeCachePath('relative')).toThrow('Absolute path')
  })

  it('service workers are none, and an unknown version throws', async () => {
    const { electron } = await composed()
    const workers = electron.session.defaultSession.serviceWorkers
    expect(workers.getAllRunning()).toEqual({})
    expect(() => workers.getInfoFromVersionID(1)).toThrow('version_id')
    expect(workers.getWorkerFromVersionID(1)).toBeUndefined()
    await expect(workers.startWorkerForScope('https://a.test/')).rejects.toThrow('Failed to start')
  })
})
