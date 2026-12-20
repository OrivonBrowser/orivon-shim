import { describe, expect, it } from 'vitest'
import { getCallerLocation } from '../caller-location.js'

/** Asks for the location of whoever called it, as `test()` does. */
function wantsItsCaller (): ReturnType<typeof getCallerLocation> {
  return getCallerLocation()
}

describe('getCallerLocation', () => {
  it('names the file, line and column of a plain caller', () => {
    const location = wantsItsCaller()
    expect(location?.[2]).toMatch(/caller-location\.test\.ts$/)
    expect(location?.[0]).toBeGreaterThan(0)
    expect(location?.[1]).toBeGreaterThan(0)
  })

  it('names nothing for a caller made by eval or by new Function, as Node reports no location for them', () => {
    expect(eval('wantsItsCaller()')).toBeUndefined() // eslint-disable-line no-eval
    expect(new Function('wantsItsCaller', 'return wantsItsCaller()')(wantsItsCaller)).toBeUndefined() // eslint-disable-line no-new-func
  })

  it('names the file of a caller that ran after a timer or a microtask', async () => {
    const afterMicrotask = await Promise.resolve().then(() => wantsItsCaller())
    expect(afterMicrotask?.[2]).toMatch(/caller-location\.test\.ts$/)
    const afterTimer = await new Promise<ReturnType<typeof getCallerLocation>>((resolve) => { setTimeout(() => { resolve(wantsItsCaller()) }, 1) })
    expect(afterTimer?.[2]).toMatch(/caller-location\.test\.ts$/)
  })
})
