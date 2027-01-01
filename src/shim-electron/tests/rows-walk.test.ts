// Every row of `support-rows.ts`, held to the `electron` module composed from the real parts, by what it says the
// member does; then the rule for the members no row names, and the specifiers that answer the one module.

import { describe, expect, it } from 'vitest'
import { ELECTRON_FUNCTIONS } from '../inert.js'
import { ELECTRON_SPECIFIERS, type ElectronModule } from '../runtime.js'
import { MODULE_ABOUT, SUPPORT_ROWS, UNLISTED, type SupportBehaviour, type SupportRow } from '../support-rows.js'
import { ELSEWHERE } from '../support-row.js'
import { bodyIsRefusal } from '../../shim/tests/support/support-surface.js'
import { realPage } from './support/real-page.js'
import { refOf, rowTarget } from './support/row-target.js'

const ELECTRON_THROWS = ['dialog.showCertificateTrustDialog', 'nativeImage.getNativeHandle', 'inAppPurchase.purchaseProduct']

const of = (...behaviours: SupportBehaviour[]): SupportRow[] => SUPPORT_ROWS.filter((row) => behaviours.includes(row.behaviour))

async function composed (): Promise<ElectronModule> {
  const { electron } = realPage()
  await electron.app.whenReady()
  return electron
}

/** What a call of the member with no argument did: what it answered, or what it threw. */
function called (electron: ElectronModule, row: SupportRow): { answer?: unknown, threw?: any } {
  const { holder, value } = rowTarget(electron, refOf(row))
  if (typeof value !== 'function') return { threw: new Error(`${row.api} reads ${typeof value}, not a function`) }
  try { return { answer: Reflect.apply(value, holder, []) } } catch (error) { return { threw: error } }
}

describe('every support row, against the electron module of the real parts', () => {
  it('works, partial, different: the member is there, a file built it, and it is no refusal', async () => {
    const electron = await composed()
    const wrong: string[] = []
    for (const row of of('works', 'partial', 'different')) {
      const { holder, name, value } = rowTarget(electron, refOf(row))
      if (holder === undefined || value === undefined) wrong.push(`${row.kind} ${row.api} reads undefined`)
      else if (!(name in holder)) wrong.push(`${row.kind} ${row.api} is a stand-in`)
      // Electron's own calls throw on Linux, which `dialog.test.ts` and `unlisted-names-desktop.test.ts` hold against
      // the recorded facts.
      else if (!ELECTRON_THROWS.includes(row.api) && bodyIsRefusal(value)) wrong.push(`${row.kind} ${row.api} is a refusal`)
    }
    expect(wrong).toEqual([])
  })

  it('inert: a call does nothing and answers the row\'s value, and a property reads it', async () => {
    const electron = await composed()
    const wrong: string[] = []
    for (const row of of('inert')) {
      const { holder, value } = rowTarget(electron, refOf(row))
      if (holder === undefined) { wrong.push(`${row.kind} ${row.api} has no object to be read off`); continue }
      const outcome = typeof value === 'function' ? called(electron, row) : { answer: value }
      if (outcome.threw !== undefined) wrong.push(`${row.kind} ${row.api} threw ${String(outcome.threw)}`)
      else expect(outcome.answer, `${row.kind} ${row.api}`).toEqual(row.returns)
    }
    expect(wrong).toEqual([])
  })

  it('rejects: a call answers a promise, and the promise rejects naming the member, for a reason of its own', async () => {
    const electron = await composed()
    for (const row of of('rejects')) {
      const { answer, threw } = called(electron, row)
      expect(threw, `${row.api} threw where it should have answered a promise`).toBeUndefined()
      expect(answer, row.api).toBeInstanceOf(Promise)
      await expect(answer, row.api).rejects.toMatchObject({ name: 'ElectronShimError', api: row.api, message: expect.stringContaining(row.api) })
      await expect(answer, row.api).rejects.not.toMatchObject({ reason: 'unimplemented' })
    }
  })

  it('throws: a call throws naming the member, for a reason of its own', async () => {
    const electron = await composed()
    for (const row of of('throws')) {
      const { value } = rowTarget(electron, refOf(row))
      // A row of an export that is an object speaks of every function of it.
      const whole = typeof value === 'object' && value !== null && !row.api.includes('.')
      const api = whole ? `${row.api}.anyFunctionOfIt` : row.api
      const threw = whole ? called(electron, { ...row, api }).threw : called(electron, row).threw
      expect(threw, row.api).toMatchObject({ name: 'ElectronShimError', api, message: expect.stringContaining(row.api) })
      expect(threw.reason, `${row.api} refuses as a member nobody considered`).not.toBe('unimplemented')
    }
  })

  it('an emitter keeps a listener for an event its row does not list, and never calls it', async () => {
    const electron = await composed()
    const listened = SUPPORT_ROWS.filter((row) => row.events !== undefined && row.api.endsWith('.on'))
    expect(listened.length).toBeGreaterThan(8)
    for (const row of listened) {
      const { holder } = rowTarget(electron, refOf(row))
      const listener = (): void => { throw new Error(`${row.api} called a listener of an event that never fires`) }
      expect(holder?.on('an-event-no-row-lists', listener), row.api).toBe(holder)
      expect(holder?.listenerCount('an-event-no-row-lists'), row.api).toBe(1)
      holder?.removeListener('an-event-no-row-lists', listener)
    }
  })
})

describe('a member no row names', () => {
  it('is a function for every function of Electron on app, a window, a webContents and the session', async () => {
    const electron = await composed()
    const missing: string[] = []
    // A function Electron has on macOS or Windows alone is absent on Linux, as its row says, and reads `undefined`.
    const absent = new Set(of('inert').filter((row) => (row.level === 'full' || row.limit === ELSEWHERE.limit) && row.returns === undefined && /\bundefined\b/.test(row.note)).map((row) => `${row.kind} ${row.api}`))
    for (const { owner, kind, names } of ELECTRON_FUNCTIONS) {
      for (const entry of names.split(' ')) {
        const member = entry.replace(/\*$/, '')
        const expected = absent.has(`${kind} ${owner}.${member}`) ? 'undefined' : 'function'
        if (typeof rowTarget(electron, { owner, member, kind }).value !== expected) missing.push(`${kind} ${owner}.${member}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('rejects by name where Electron answers a promise and throws by name otherwise, when no row names it', async () => {
    const electron = await composed()
    const listed = new Set(SUPPORT_ROWS.map((row) => `${row.kind} ${row.api}`))
    // Nearly every function has a row, so few are left here; `inert.test.ts` holds the rule over names of its own.
    for (const { owner, kind, names } of ELECTRON_FUNCTIONS) {
      for (const entry of names.split(' ')) {
        const member = entry.replace(/\*$/, '')
        const { holder, name, value } = rowTarget(electron, { owner, member, kind })
        // A member a file built is that file's to answer for.
        if (listed.has(`${kind} ${owner}.${member}`) || holder === undefined || !bodyIsRefusal(value) || !(name in holder)) continue
        const expected = { name: 'ElectronShimError', reason: 'unimplemented', api: `${owner}.${member}` }
        if (entry.endsWith('*')) await expect(Reflect.apply(value as () => unknown, holder, []), entry).rejects.toMatchObject(expected)
        else expect(() => Reflect.apply(value as () => unknown, holder, []), entry).toThrow(expect.objectContaining(expected))
      }
    }
  })

  it('is spoken for by one rule, which the table states with the exports', () => {
    expect(MODULE_ABOUT.electron).toContain(UNLISTED)
    expect(UNLISTED).toMatch(/throws an error naming it/)
    expect(UNLISTED).toMatch(/rejects with that error/)
    expect(UNLISTED).toMatch(/kept and never called/)
  })
})

describe('the specifiers of the electron module', () => {
  it('all answer the one module, and the table says so', () => {
    const { runtime, electron } = realPage()
    expect(ELECTRON_SPECIFIERS).toEqual(expect.arrayContaining(['electron', 'electron/main', 'electron/renderer', 'electron/common', 'electron/utility', '@electron/remote']))
    for (const specifier of ELECTRON_SPECIFIERS) expect(runtime.require(specifier), specifier).toBe(electron)
    for (const specifier of ['electron/main', 'electron/renderer', 'electron/common', 'electron/utility', '@electron/remote']) expect(MODULE_ABOUT.electron).toContain(`\`${specifier}\``)
  })
})
