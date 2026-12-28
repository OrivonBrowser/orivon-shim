// A refusal that no wait ends (the storage quota, a full disk, a size) is the call's own answer at once.

import { describe, expect, it } from 'vitest'
import { retryLimited, retryLimitedInLine } from '../../limit-retry.js'
import { retriedSync } from '../sync-orivon.js'

const quota = (): Error => Object.assign(new Error("this write would exceed the app's declared storage quota"), { code: 'limit' })
const full = (): Error => Object.assign(new Error('the filesystem operation failed'), { code: 'limit', platformCode: 'ENOSPC' })

describe.each([['the quota', quota], ['a full disk', full]])('%s', (_name, refusal) => {
  it('is thrown after one ask, blocking or not', async () => {
    let asks = 0
    const run = (): never => { asks += 1; throw refusal() }
    const started = performance.now()
    expect(() => retriedSync(run)).toThrow()
    expect(asks).toBe(1)
    await expect(retryLimited(async () => run())).rejects.toThrow()
    await expect(retryLimitedInLine(async () => run())).rejects.toThrow()
    expect(asks).toBe(3)
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
