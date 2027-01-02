// The files the shim keeps for itself, where Windows refuses a call on one because somebody has it open for a moment: the record of a mode, the
// mark of a name in the root. The link store's first token is in windows-first-link.test.ts.

import { existsSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LINK_DIR, recordNameFor } from '../store-keys.js'
import { start } from './support/held-disk.js'
import { unloadShim } from './support/shim-on-disk.js'

afterEach(async () => {
  await unloadShim()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const RECORD = `${LINK_DIR}/${recordNameFor('a')}`

const modeOf = (stat: { mode: number | bigint } | undefined): number => Number(stat?.mode) & 0o777

describe('the record of a mode, while somebody has its file open', () => {
  it('is written, read by another realm, and removed', async () => {
    const on = await start(undefined)
    await on.fs.promises.writeFile('a', 'text')
    on.refuse('writeFile', RECORD, 2)
    await on.fs.promises.chmod('a', 0o600)
    expect(on.refused()).toBe(2)
    const other = await on.another()
    on.refuse('readFile', RECORD, 2)
    expect(modeOf(await other.promises.stat('a'))).toBe(0o600)
    expect(on.refused()).toBe(2)
    on.refuse('rm', RECORD, 2)
    await other.promises.unlink('a')
    await vi.waitFor(() => { expect(existsSync(on.at(RECORD))).toBe(false) })
    expect(on.refused()).toBe(2)
  })

  it.each(['page', 'worker'] as const)('is written, read by another realm, and removed, by calls that block: a %s', async (twin) => {
    const on = await start(twin)
    on.fs.writeFileSync('a', 'text')
    on.refuse('writeFile', RECORD, 2)
    on.fs.chmodSync('a', 0o600)
    expect(on.refused()).toBe(2)
    const other = await on.another()
    await other.promises.stat('a')
    const third = await on.another()
    on.refuse('readFile', RECORD, 2)
    expect(modeOf(third.statSync('a'))).toBe(0o600)
    on.refuse('rm', RECORD, 2)
    third.unlinkSync('a')
    await vi.waitFor(() => { expect(existsSync(on.at(RECORD))).toBe(false) })
    expect(on.refused()).toBe(2)
  })

  it('fails the call where it stays held for a second, as it came', async () => {
    const on = await start(undefined)
    await on.fs.promises.writeFile('a', 'text')
    on.refuse('writeFile', RECORD, Infinity)
    const before = performance.now()
    await expect(on.fs.promises.chmod('a', 0o600)).rejects.toMatchObject({ code: 'denied' })
    expect(performance.now() - before).toBeGreaterThan(900)
  })

  it('is asked for once on another system, where the refusal is the answer', async () => {
    const on = await start(undefined, 'Linux x86_64')
    await on.fs.promises.writeFile('a', 'text')
    on.refuse('writeFile', RECORD, 1)
    await expect(on.fs.promises.chmod('a', 0o600)).rejects.toMatchObject({ code: 'denied' })
    expect(on.refused()).toBe(1)
  })
})

describe.each(['page', 'worker'] as const)('records that nobody may read for good, in a call that blocks: a %s', (twin) => {
  it('hold it up for a second between them, and the next ones not at all', async () => {
    const on = await start(twin)
    await on.fs.promises.mkdir('d')
    for (const name of ['a', 'b', 'd/1', 'd/2', 'd/3', 'd/4']) {
      await on.fs.promises.writeFile(name, 'text')
      await on.fs.promises.chmod(name, 0o600)
    }
    const other = await on.another()
    // It lists the records, and reads none of them.
    await other.promises.stat('d')
    on.refuse('readFile', `${LINK_DIR}/m`, Infinity)
    const took = (call: () => void): number => { const before = performance.now(); call(); return performance.now() - before }
    const first = took(() => { other.renameSync('d', 'e') })
    expect(first).toBeGreaterThan(900)
    expect(first).toBeLessThan(1900)
    expect(took(() => { other.renameSync('e', 'f') })).toBeLessThan(500)
    expect(took(() => { other.statSync('b'); other.unlinkSync('a') })).toBeLessThan(500)
    // Each is asked for all the same, and read once it can be.
    on.refuse('readFile', `${LINK_DIR}/m`, 0)
    expect(modeOf(other.statSync('b'))).toBe(0o600)
  })
})

it('a mode set by a call that blocks stays, where an earlier one still waited for its record', async () => {
  const on = await start('worker')
  await on.fs.promises.writeFile('a', 'text')
  on.refuse('writeFile', RECORD, 5)
  const earlier = on.fs.promises.chmod('a', 0o600)
  await vi.waitFor(() => { expect(on.refused()).toBeGreaterThan(2) }, { interval: 1 })
  // Nobody has the file open now.
  on.refuse('writeFile', RECORD, 0)
  on.fs.chmodSync('a', 0o640)
  await earlier
  expect(modeOf(await on.fs.promises.stat('a'))).toBe(0o640)
  expect(modeOf(await (await on.another()).promises.stat('a'))).toBe(0o640)
})

it('the mark of a name in the root is made and removed while somebody has it open', async () => {
  const on = await start(undefined)
  on.refuse('writeFile', '.orivon-shim-root/', 2)
  await on.fs.promises.writeFile('a', 'text')
  await vi.waitFor(() => { expect(existsSync(on.at('.orivon-shim-root/a'))).toBe(true) })
  on.refuse('rm', '.orivon-shim-root/', 2)
  await on.fs.promises.unlink('a')
  await vi.waitFor(() => { expect(existsSync(on.at('.orivon-shim-root/a'))).toBe(false) })
  expect(on.refused()).toBe(2)
})
