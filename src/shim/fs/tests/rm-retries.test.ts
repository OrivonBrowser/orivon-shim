// `maxRetries` and `retryDelay` of `rm` and `rmdir`: the same failure is injected into Node's own `fs` (its `unlink` or `rmdir`, in a
// Node process of its own, so the patch is in place before Node loads its removal code) and into the broker's `rm` under the shim,
// and the number of times each asks, and what each answers, are held equal.

import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { loadShim, unloadShim } from './support/shim-on-disk.js'

interface Case {
  readonly name: string
  readonly method: 'rm' | 'rmdir'
  readonly form: 'callback' | 'promise'
  readonly target: 'file' | 'folder'
  readonly code: string
  /** How many calls fail before one is let through. */
  readonly failures: number
  readonly options: { recursive?: boolean, maxRetries?: number, retryDelay?: number }
  /** The target is removed by someone else as the first call fails. */
  readonly gone?: boolean
}

interface Answer { outcome: string, attempts: number, waits: number[] }

const file = { method: 'rm', form: 'callback', target: 'file' } as const
const CASES: Case[] = [
  ...['EBUSY', 'EMFILE', 'ENFILE', 'ENOTEMPTY', 'EPERM', 'EACCES', 'EIO'].map((code) => ({ ...file, name: `always ${code}`, code, failures: 99, options: { maxRetries: 2, retryDelay: 20 } })),
  { ...file, name: 'no maxRetries', code: 'EBUSY', failures: 99, options: {} },
  { ...file, form: 'promise', name: 'two failures then success', code: 'EBUSY', failures: 2, options: { maxRetries: 3, retryDelay: 20 } },
  { ...file, form: 'promise', name: 'the file gone by the retry', code: 'EBUSY', failures: 1, options: { maxRetries: 3, retryDelay: 10 }, gone: true },
  { name: 'recursive rmdir', method: 'rmdir', form: 'callback', target: 'folder', code: 'EBUSY', failures: 99, options: { recursive: true, maxRetries: 2, retryDelay: 20 } },
  { name: 'recursive rmdir, promise', method: 'rmdir', form: 'promise', target: 'folder', code: 'EBUSY', failures: 1, options: { recursive: true, maxRetries: 2, retryDelay: 20 } }
]

const NODE_SIDE = `
const fs = require('fs'), path = require('path'), os = require('os')
const cases = JSON.parse(process.argv[1])
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orivon-rm-retries-'))
let plan
// The calls under test, taken before the patch: \`rmdir\` is both the call and what the removal code asks of \`fs\`.
const api = { rm: fs.rm, rmdir: fs.rmdir }
for (const name of ['unlink', 'rmdir']) {
  const real = fs[name]
  fs[name] = function (target, ...rest) {
    const counted = plan.case.target === 'file' ? name === 'unlink' : name === 'rmdir'
    if (!counted) return real.call(fs, target, ...rest)
    plan.times.push(Date.now())
    if (plan.times.length > plan.case.failures) return real.call(fs, target, ...rest)
    if (plan.case.gone) fs.rmSync(target)
    const callback = rest[rest.length - 1]
    process.nextTick(() => callback(Object.assign(new Error(plan.case.code), { code: plan.case.code })))
  }
}
;(async () => {
  const answers = []
  for (const [index, one] of cases.entries()) {
    const target = path.join(dir, 't' + index)
    if (one.target === 'file') fs.writeFileSync(target, 'x'); else fs.mkdirSync(target)
    plan = { case: one, times: [] }
    const outcome = await new Promise((resolve) => {
      if (one.form === 'promise') fs.promises[one.method](target, one.options).then(() => resolve('ok'), (error) => resolve(error.code))
      else api[one.method](target, one.options, (error) => resolve(error ? error.code : 'ok'))
    })
    answers.push({ outcome, attempts: plan.times.length, waits: plan.times.slice(1).map((at, i) => at - plan.times[i]) })
  }
  fs.rmSync(dir, { recursive: true, force: true })
  process.stdout.write(JSON.stringify(answers))
})()
`

async function shimSide (one: Case): Promise<Answer> {
  const { fs, disk } = await loadShim()
  if (one.target === 'file') await disk.orivon.fs.writeFile('t', new TextEncoder().encode('x'))
  else await disk.orivon.fs.mkdir('t')
  const broker = (globalThis as unknown as { orivon: { fs: { rm: (path: string, opts?: unknown) => Promise<void> } } }).orivon.fs
  const real = broker.rm
  const times: number[] = []
  broker.rm = async (path, opts) => {
    times.push(Date.now())
    if (times.length > one.failures) { await real(path, opts); return }
    if (one.gone === true) await real(path, opts)
    throw Object.assign(new Error(one.code), { name: 'OrivonError', code: 'internal', platformCode: one.code })
  }
  const outcome = await new Promise<string>((resolve) => {
    const done = (error?: { code: string } | null): void => { resolve(error === null || error === undefined ? 'ok' : error.code) }
    if (one.form === 'promise') (fs.promises[one.method] as (p: string, o: unknown) => Promise<void>)('t', one.options).then(() => { done() }, done)
    else (fs[one.method] as (p: string, o: unknown, cb: typeof done) => void)('t', one.options, done)
  })
  return { outcome, attempts: times.length, waits: times.slice(1).map((at, i) => at - (times[i] as number)) }
}

afterEach(async () => { await unloadShim() })

describe('rm and rmdir ask again as Node does', () => {
  const node = JSON.parse(execFileSync(process.execPath, ['-e', NODE_SIDE, JSON.stringify(CASES)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })) as Answer[]

  for (const [index, one] of CASES.entries()) {
    // Node on Windows asks again after EPERM in a way of its own.
    it.skipIf(process.platform === 'win32' && one.name === 'always EPERM')(one.name, async () => {
      const expected = node[index] as Answer
      const shim = await shimSide(one)
      expect(shim.outcome).toBe(expected.outcome)
      // A retry of Node's looks first and asks nothing of a target that is gone; the shim's one call learns it from the broker.
      expect(shim.attempts).toBe(expected.attempts + (one.gone === true ? 1 : 0))
      // Each wait is `retryDelay` longer than the one before it; a timer may fire a millisecond early.
      shim.waits.forEach((wait, retry) => { expect(wait).toBeGreaterThanOrEqual((retry + 1) * (one.options.retryDelay ?? 100) - 2) })
    })
  }

  it('asks once for a non-recursive rmdir, which Node never asks again', async () => {
    const shim = await shimSide({ name: 'empty folder', method: 'rmdir', form: 'callback', target: 'folder', code: 'EBUSY', failures: 99, options: { maxRetries: 3, retryDelay: 10 } })
    expect(shim).toEqual({ outcome: 'EBUSY', attempts: 1, waits: [] })
  })
})
