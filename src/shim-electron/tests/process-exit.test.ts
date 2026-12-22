// `process.exit` in main ends the app, and only where the realm has no end of its own.

import { describe, expect, it } from 'vitest'
import { exitWithApp, ProcessExited } from '../process-exit.js'
import type { RealmGlobal } from '../seams.js'

const HOST = Symbol.for('orivon.process.host')

describe('process.exit in main', () => {
  it('ends the app with the code, and throws what nothing reports', () => {
    const host: { end?: (code: number | null) => never } = {}
    const codes: number[] = []
    const target = new EventTarget()
    exitWithApp({ process: { reallyExit: { [HOST]: host } }, addEventListener: target.addEventListener.bind(target) } as unknown as RealmGlobal, (code) => { codes.push(code) })
    expect(() => host.end!(3)).toThrow(ProcessExited)
    expect(codes).toEqual([3])
    const event = Object.assign(new Event('error', { cancelable: true }), { error: new ProcessExited() })
    target.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it('leaves a realm that ends by itself, and one with no process', () => {
    const own = (): never => { throw new Error('own') }
    const host = { end: own }
    exitWithApp({ process: { reallyExit: { [HOST]: host } } } as unknown as RealmGlobal, () => {})
    exitWithApp({} as unknown as RealmGlobal, () => {})
    expect(host.end).toBe(own)
  })
})
