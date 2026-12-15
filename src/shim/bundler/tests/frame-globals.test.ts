// What the runtime script's first module gives the frame of a hidden window, and the realms it leaves alone. The
// realms here are plain objects standing for a window: `installGlobals` writes onto any target.

import { describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { RUNTIME_GLOBAL, type ProcessLike, type RealmGlobal, type RuntimeApi } from '../../../shim-electron/seams.js'
import { giveFrameGlobals } from '../frame-globals.js'

/** A tab whose boot has loaded a runtime, with Node's globals the browser gave it, and a frame under it whose boot left its env. */
function pair (): { tab: RealmGlobal, frame: RealmGlobal } {
  const tab: RealmGlobal = { orivon: { version: 0 } as unknown as Orivon, process: { env: { HOME: '/orivon/app', SET_BY_MAIN: '1' } } as unknown as ProcessLike }
  tab[RUNTIME_GLOBAL] = { env: {} as never, runtime: {} as RuntimeApi }
  const frame: RealmGlobal = { parent: tab }
  frame[RUNTIME_GLOBAL] = { env: {} as never, runtime: null }
  return { tab, frame }
}

describe("a hidden window's frame", () => {
  it("is given Node's globals of its own, and the tab's orivon", () => {
    const { tab, frame } = pair()
    giveFrameGlobals(frame)
    expect(frame.process).toBeDefined()
    expect(frame.process).not.toBe(tab.process)
    expect(frame.process?.versions.node).toMatch(/^\d+\.\d+\.\d+$/)
    expect(frame.global).toBe(frame)
    expect([typeof frame.setImmediate, typeof frame.clearImmediate]).toEqual(['function', 'function'])
    // Node's own descriptor for `Buffer`, and the package's class.
    expect(Object.getOwnPropertyDescriptor(frame, 'Buffer')).toMatchObject({ writable: true, configurable: true, enumerable: false })
    expect((frame.Buffer as { from: (text: string) => Uint8Array }).from('e')).toHaveLength(1)
    // `process.env` begins as a copy of the tab's: a later change on either side is that side's own.
    expect(frame.process?.env).toEqual(tab.process?.env)
    ;(frame.process as { env: Record<string, string> }).env.SET_BY_FRAME = '1'
    expect(tab.process?.env.SET_BY_FRAME).toBeUndefined()
    expect(frame.orivon).toBe(tab.orivon)
  })

  it('is left as it is where it has a process, or its boot left no env, and so are the tab and a page under no runtime', () => {
    const own = { env: {} } as unknown as ProcessLike
    const { frame: holding } = pair()
    holding.process = own
    giveFrameGlobals(holding)
    expect([holding.process, holding.Buffer, holding.global]).toEqual([own, undefined, undefined])

    const { frame: unbooted } = pair()
    delete unbooted[RUNTIME_GLOBAL]
    const { frame: orphan } = pair()
    delete (orphan.parent as RealmGlobal)[RUNTIME_GLOBAL]
    const self: RealmGlobal = {}
    Object.assign(self, { parent: self, [RUNTIME_GLOBAL]: { env: {}, runtime: null } })
    for (const realm of [unbooted, orphan, self]) {
      giveFrameGlobals(realm)
      expect([realm.process, realm.Buffer, realm.orivon]).toEqual([undefined, undefined, undefined])
    }
  })
})
