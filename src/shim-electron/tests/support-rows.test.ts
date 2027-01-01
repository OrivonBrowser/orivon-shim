import { describe, expect, it } from 'vitest'
import EXPORT_DATA from '../generated/electron-exports.json'
import { REMOTE_MAIN_SPECIFIER } from '../remote.js'
import { LEVEL_OF_BEHAVIOUR, MODULE_ABOUT, REMOTE_MAIN_MODULE, SUPPORT_ROWS, WEBVIEW_MODULE, levelOf, type SupportRow } from '../support-rows.js'

const row = (fields: Partial<SupportRow>): SupportRow => ({
  api: 'app.dock', kind: 'static', behaviour: 'inert', note: 'There is no dock.', report: 'does nothing', side: 'main', ...fields
})

describe('the Electron support rows', () => {
  it('reads a row\'s level off its behaviour', () => {
    expect(LEVEL_OF_BEHAVIOUR).toEqual({
      works: 'full', partial: 'partial', different: 'different', inert: 'partial', rejects: 'unsupported', throws: 'unsupported'
    })
    expect(levelOf(row({ behaviour: 'works' }))).toBe('full')
    expect(levelOf(row({ behaviour: 'inert' }))).toBe('partial')
    expect(levelOf(row({ behaviour: 'rejects' }))).toBe('unsupported')
  })

  it('keeps the level a row states, which is how a row says security', () => {
    expect(levelOf(row({ behaviour: 'different', level: 'security' }))).toBe('security')
  })

  it('says what is lost, and whether it can be built, in every row that loses something', () => {
    const wrong: string[] = []
    for (const each of [...SUPPORT_ROWS, ...REMOTE_MAIN_MODULE.rows, ...WEBVIEW_MODULE.rows]) {
      const level = levelOf(each)
      const loses = level === 'partial' || level === 'unsupported'
      if (loses && (each.limit === undefined || each.fix === undefined)) wrong.push(`${each.api}: no limit and fix`)
      if ((level === 'full' || level === 'different') && (each.limit !== undefined || each.fix !== undefined)) wrong.push(`${each.api}: a limit on a ${level} row`)
      if ((each.limit === undefined) !== (each.fix === undefined)) wrong.push(`${each.api}: limit and fix go together`)
      if (each.limit !== undefined && !/^[\x20-\x7e]+\.$/.test(each.limit)) wrong.push(`${each.api}: limit is not one plain sentence`)
    }
    expect(wrong).toEqual([])
  })

  it('names every row once', () => {
    const names = SUPPORT_ROWS.map((each) => `${each.kind} ${each.api}`)
    expect(names.length).toBeGreaterThan(400)
    expect(names.filter((name, at) => names.indexOf(name) !== at)).toEqual([])
  })

  it('names an export of Electron or a member of one in every row, or `remote`', () => {
    const exports = new Set([...EXPORT_DATA.exports.map((each) => each.name), 'remote'])
    expect(SUPPORT_ROWS.map((each) => each.api).filter((api) => !exports.has(api.split('.')[0] ?? '') || /[^\w.]/.test(api))).toEqual([])
  })

  it('writes every note and report line as support.json takes them', () => {
    const isAscii = (text: string): boolean => /^[\x20-\x7e]*$/.test(text)
    const wrong: string[] = []
    for (const each of [...SUPPORT_ROWS, ...REMOTE_MAIN_MODULE.rows, ...WEBVIEW_MODULE.rows]) {
      const silent = levelOf(each) === 'full'
      if (!isAscii(each.note) || (!silent && each.note === '')) wrong.push(`${each.api}: note`)
      if (!isAscii(each.report) || (!silent && each.report === '')) wrong.push(`${each.api}: report`)
      if (each.report.length > 60 || /^[A-Z]/.test(each.report) || each.report.endsWith('.')) wrong.push(`${each.api}: report line`)
      if (each.returns !== undefined && each.behaviour !== 'inert') wrong.push(`${each.api}: returns on a row that is not inert`)
    }
    expect(wrong).toEqual([])
  })

  it('say in the report line what the member it stands beside answers or does, where one note speaks of several', () => {
    const lines = Object.fromEntries(SUPPORT_ROWS.map((each) => [`${each.kind} ${each.api}`, [each.note, each.report]]))
    const reports = (...apis: string[]): Array<string | undefined> => apis.map((api) => lines[api]?.[1])
    expect(lines['static app.isPackaged']).toEqual(['Reads `true`, as in a packaged app.', 'always true'])
    expect(lines['static app.getLocale']?.[0]).not.toContain('isPackaged')
    expect(reports('static app.getVersion', 'static app.getName')).toEqual(['answers from the manifest', 'answers from package.json, else from the manifest'])
    expect(reports('instance BrowserWindow.getSize', 'instance BrowserWindow.getPosition')).toEqual(['the page\'s inner size', 'the browser window\'s place on the screen'])
    expect(reports('instance BrowserWindow.show', 'instance BrowserWindow.focus', 'instance BrowserWindow.setBackgroundColor'))
      .toEqual(['paints a later window; the tab is on screen', 'focuses the window as far as a browser lets it', 'paints behind the page'])
    expect(reports('instance webContents.focus', 'instance webContents.reload')).toEqual(['focuses the page as far as a browser lets it', 'the tab\'s own page starts the app over'])
    expect(reports('instance webContents.executeJavaScript', 'instance webContents.insertCSS', 'instance webContents.removeInsertedCSS'))
      .toEqual(['a window\'s one world; a view\'s page has a world of its own', 'a style the page\'s policy does not drop', 'a style the page\'s policy does not drop'])
    // A page of a hidden window is among what these answer.
    expect(reports('static BrowserWindow.fromId', 'static webContents.fromId')).toEqual(['answers among the tab and its later windows', 'answers among the pages of the app\'s windows'])
  })

  it('hold the remote module\'s main side apart, under the specifier code imports it with: initialize and enable do nothing', () => {
    expect(REMOTE_MAIN_MODULE.name).toBe(REMOTE_MAIN_SPECIFIER)
    expect(REMOTE_MAIN_MODULE.rows.map((each) => [each.api, each.kind, each.behaviour, each.returns, each.side]))
      .toEqual([['initialize', 'static', 'inert', undefined, 'main'], ['enable', 'static', 'inert', undefined, 'main']])
    expect(REMOTE_MAIN_MODULE.rows.map((each) => each.report)).toEqual(['does nothing: main and the page run in one realm', 'does nothing: main and the page run in one realm'])
    expect(/^[\x20-\x7e]+$/.test(REMOTE_MAIN_MODULE.about)).toBe(true)
    // Not among the rows of `electron`: a row there would make `initialize` an export of it.
    expect(SUPPORT_ROWS.filter((each) => ['initialize', 'enable'].includes(each.api.split('.')[0] ?? ''))).toEqual([])
  })

  it('says one line about every export a row names, and about the exports themselves', () => {
    const owners = new Set(SUPPORT_ROWS.filter((each) => each.api.includes('.')).map((each) => each.api.split('.')[0] ?? ''))
    expect([...owners].filter((owner) => !Object.hasOwn(MODULE_ABOUT, owner))).toEqual([])
    expect(Object.keys(MODULE_ABOUT).filter((owner) => owner !== 'electron' && !owners.has(owner))).toEqual([])
    expect(Object.values(MODULE_ABOUT).filter((about) => about === '' || !/^[\x20-\x7e]*$/.test(about))).toEqual([])
  })
})
