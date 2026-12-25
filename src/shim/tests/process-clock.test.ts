// process.hrtime, process.hrtime.bigint and process.uptime. The page's clock is performance.now() over the realm's time origin
// (globals.ts says why), so the values differ from Node's, which counts from an arbitrary point of the machine; what a
// program does with them is held equal to Node's beside it: the same argument checks and messages, the same borrow of a
// second, the same shapes. The cases hide the clock's value, which no two processes share.

import { describe, expect, it } from 'vitest'
import { pageProcess, inNode, inPage } from './support/process-beside-node.js'

const CASES: Record<string, string> = {
  'no argument: a pair of whole numbers': "const r = process.hrtime(); log(Array.isArray(r), r.length, Number.isInteger(r[0]), Number.isInteger(r[1]), r[1] >= 0 && r[1] < 1e9)",
  'a pair of one': "process.hrtime([1])",
  'a pair of three': "process.hrtime([1, 2, 3])",
  'an empty pair': "process.hrtime([])",
  'a string': "process.hrtime('a')",
  'a number': "process.hrtime(1)",
  'null': "process.hrtime(null)",
  'an object': "process.hrtime({})",
  'undefined is no argument': "log(process.hrtime(undefined).length)",
  'a string inside the pair': "const r = process.hrtime([1, 'a']); log(Number.isNaN(r[1]), Number.isInteger(r[0]))",
  'a string first inside the pair': "const r = process.hrtime(['a', 1]); log(Number.isNaN(r[0]))",
  'a BigInt inside the pair': "process.hrtime([0n, 0])",
  'NaN inside the pair': "const r = process.hrtime([NaN, 0]); log(Number.isNaN(r[0]))",
  'a pair from the past: seconds and nanoseconds both positive': "const r = process.hrtime([1, 2]); log(r[0] > 0, r[1] >= 0 && r[1] < 1e9)",
  'nanoseconds past a second borrow one': "const r = process.hrtime([0, 1e10]); log(r[1] < 0, r[1] > -1e10)",
  'a later reading minus an earlier one is small and not negative': "const a = process.hrtime(); const b = process.hrtime(a); log(b[0] >= 0, b[1] >= 0 && b[1] < 1e9, b[0] < 5)",
  'bigint is a bigint, monotonic, and the same clock as the pair': "const [s, n] = process.hrtime(); const b = process.hrtime.bigint(); const c = process.hrtime.bigint(); const d = Number(b - (BigInt(s) * 1000000000n + BigInt(n))); log(typeof b, c >= b, d >= 0 && d < 1e9)",
  'bigint takes no argument': "log(typeof process.hrtime.bigint(1))",
  'function lengths and names': "log(process.hrtime.length, process.hrtime.name, process.hrtime.bigint.length, process.hrtime.bigint.name, process.uptime.length, process.uptime.name)",
  'what hrtime owns': "log(Object.getOwnPropertyNames(process.hrtime))",
  'taken off the process': "const { hrtime } = process; log(hrtime().length, typeof hrtime.bigint())",
  'uptime is a number of seconds with a fraction, and takes no argument': "const u = process.uptime(); const at = Date.now(); while (Date.now() - at < 200); const d = process.uptime() - u; log(typeof u, u >= 0, d > 0.15 && d < 100, typeof process.uptime(1))"
}

describe('process.hrtime and process.uptime, beside Node 24', () => {
  it.each(Object.entries(CASES))('%s', async (_name, body) => {
    const node = inNode(body)
    expect(await inPage(body)).toEqual(node)
  })
})

describe('the page\'s clock', () => {
  it('is monotonic, whole nanoseconds that are a multiple of a microsecond, and the pair and the bigint agree', () => {
    const { process } = pageProcess()
    let last = process.hrtime.bigint()
    for (let i = 0; i < 2000; i++) {
      const [seconds, nanos] = process.hrtime()
      const now = process.hrtime.bigint()
      expect(nanos % 1000).toBe(0)
      expect(now).toBeGreaterThanOrEqual(last)
      expect(BigInt(seconds) * 1_000_000_000n + BigInt(nanos)).toBeGreaterThanOrEqual(last)
      last = now
    }
  })

  it('subtracts a reading in integers: a reading taken now minus itself is zero seconds and few nanoseconds, never a float residue', () => {
    const { process } = pageProcess()
    const start = process.hrtime()
    const [seconds, nanos] = process.hrtime(start)
    expect(seconds).toBe(0)
    expect(Number.isInteger(nanos)).toBe(true)
    expect(nanos).toBeLessThan(50_000_000)
  })

  it('borrows a second when the nanoseconds of the reading are fewer than the pair\'s', () => {
    const { process } = pageProcess()
    const [seconds, nanos] = process.hrtime()
    const [diff, remainder] = process.hrtime([seconds - 1, 999_999_999])
    expect(remainder).toBeGreaterThanOrEqual(0)
    expect(remainder).toBeLessThan(1e9)
    expect(diff).toBeGreaterThanOrEqual(0)
    expect(nanos).toBeGreaterThanOrEqual(0)
  })

  it('counts from the same epoch as another realm of the page: the Unix epoch, so a forked child\'s clock is comparable', () => {
    const { process } = pageProcess()
    const [seconds] = process.hrtime()
    expect(Math.abs(seconds - Date.now() / 1000)).toBeLessThan(5)
  })

  it('uptime counts from the realm\'s start, a whole realm younger than the clock\'s epoch', () => {
    const { process } = pageProcess()
    const up = process.uptime()
    expect(up).toBeGreaterThan(0)
    expect(up).toBeLessThan(performance.now() / 1000 + 1)
    expect(process.uptime()).toBeGreaterThanOrEqual(up)
  })
})
