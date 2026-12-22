import { afterEach, describe, expect, it, vi } from 'vitest'
import { SYNCHRONOUS } from '../../worker/sync-channel.js'
import { guardedSync, retriedSync, tryStatSync } from '../sync-orivon.js'

describe('guardedSync and a rate-limited call', () => {
  it('asks again, with a growing pause, until the call is admitted', () => {
    const pauses: number[] = []
    let refused = 3
    const result = guardedSync(() => {
      if (refused-- > 0) throw Object.assign(new Error('this origin is calling too frequently; wait and retry'), { code: 'limit' })
      return 'read'
    }, undefined, (ms) => { pauses.push(ms) })
    expect(result).toBe('read')
    expect(pauses).toEqual([25, 50, 75])
  })

  it('gives up with the Node-shaped error after a bounded number of attempts', () => {
    let calls = 0
    expect(() => guardedSync(() => {
      calls += 1
      throw Object.assign(new Error('too frequently'), { code: 'limit' })
    }, undefined, () => undefined)).toThrow()
    expect(calls).toBe(41)
  })

  it('does not retry any other failure', () => {
    let calls = 0
    expect(() => guardedSync(() => {
      calls += 1
      throw Object.assign(new Error('no such file'), { code: 'not-found' })
    }, undefined, () => undefined)).toThrow()
    expect(calls).toBe(1)
  })
})

describe('existsSync\'s probe and a rate-limited call', () => {
  const holder = globalThis as unknown as Record<string, unknown>
  afterEach(() => { Reflect.deleteProperty(holder, 'orivon') })

  function withStat (stat: () => void): void {
    holder['orivon'] = { [SYNCHRONOUS]: { fs: { stat } } }
  }

  it('answers true for a file the limiter refused twice before it admitted the stat', () => {
    let refused = 2
    withStat(() => { if (refused-- > 0) throw Object.assign(new Error('too frequently'), { code: 'limit' }) })
    expect(tryStatSync('/orivon/app/present')).toBe(true)
  })

  it('answers false for a file that is missing', () => {
    withStat(() => { throw Object.assign(new Error('missing'), { code: 'not-found' }) })
    expect(tryStatSync('/orivon/app/absent')).toBe(false)
  })
})

/** A clock that moves only as it is read, so a spin ends at once. */
function quickClock (): () => void {
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => { now += 50; return now })
  return () => { clock.mockRestore() }
}

describe('retriedSync and a thread that may not block', () => {
  it('spins until the budget admits the call, far past a Worker\'s attempts', () => {
    const restore = quickClock()
    let refused = 300
    expect(guardedSync(() => { if (refused-- > 0) throw Object.assign(new Error('this origin is calling too frequently; wait and retry'), { code: 'limit' }); return 'read' }, undefined, () => false)).toBe('read')
    restore()
  })

  it('gives up after a minute of spinning', () => {
    const restore = quickClock()
    let calls = 0
    expect(() => guardedSync(() => { calls += 1; throw Object.assign(new Error('this origin is calling too frequently; wait and retry'), { code: 'limit' }) }, undefined, () => false)).toThrow()
    expect(calls).toBeGreaterThan(500)
    expect(calls).toBeLessThan(700)
    restore()
  })

  it('throws a size or quota refusal at once', () => {
    let calls = 0
    expect(() => guardedSync(() => { calls += 1; throw Object.assign(new Error('this write would exceed the declared storage quota'), { code: 'limit' }) }, undefined, () => false)).toThrow()
    expect(calls).toBe(1)
  })

  it('returns the value once a refused call is admitted', () => {
    let refused = 1
    expect(retriedSync(() => { if (refused-- > 0) throw Object.assign(new Error('too frequently'), { code: 'limit' }); return 7 })).toBe(7)
  })
})
