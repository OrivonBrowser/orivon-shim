// The rename past open files on Windows (rename-over-open.ts), with each of its steps failing in turn and with two renames
// at once: whatever fails, each file is whole under a name the app knows, every waiting call is answered, and nothing the
// app closed is left open.

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { windowsRules } from '../../tests/support/windows-host.js'
import { loadShim, rejectionOf, unloadShim } from './support/shim-on-disk.js'

afterEach(async () => {
  vi.unstubAllGlobals()
  await unloadShim()
})

type Member = (...args: unknown[]) => Promise<unknown>

const refusal = (): Error => Object.assign(new Error('the filesystem operation failed'), { code: 'denied' })
const busy = (): Error => Object.assign(new Error('too many calls'), { code: 'limit' })

async function windows () {
  vi.stubGlobal('navigator', { platform: 'Win32' })
  const loaded = await loadShim()
  const files = (globalThis as unknown as { orivon: { fs: Record<string, Member> } }).orivon.fs
  const rules = windowsRules(files as never)
  /** The calls of `member` numbered in `nth` (from 1) fail with `error`. */
  const fail = (member: string, nth: number[], error: () => Error = refusal): void => {
    const real = files[member] as Member
    let calls = 0
    files[member] = async (...args) => {
      calls += 1
      if (nth.includes(calls)) throw error()
      return await real(...args)
    }
  }
  return { ...loaded, files, rules, fail }
}

type Windows = Awaited<ReturnType<typeof windows>>

/** What each file on the disk holds, by its path. */
async function onDisk (on: Windows, folder = ''): Promise<Record<string, string>> {
  const found: Record<string, string> = {}
  for (const entry of await readdir(join(on.disk.root, folder), { withFileTypes: true })) {
    // The shim's own folders are not the app's files.
    if (entry.name.startsWith('.orivon')) continue
    const path = folder === '' ? entry.name : `${folder}/${entry.name}`
    if (entry.isDirectory()) Object.assign(found, await onDisk(on, path))
    else found[path.replace(/\.replaced-.*/, '.replaced')] = await readFile(join(on.disk.root, path), 'utf8')
  }
  return found
}

const text = async (handle: { read: (b: Uint8Array, o: number, l: number, p: number) => Promise<{ bytesRead: number }> }): Promise<string> => {
  const bytes = new Uint8Array(32)
  const { bytesRead } = await handle.read(bytes, 0, 32, 0)
  return new TextDecoder().decode(bytes.subarray(0, bytesRead))
}

/** `new` renamed onto `target`, which is held open: rename 1 is refused, 2 moves the target aside, 3 takes its name, 4 puts it back. */
describe.each([
  ['moving the target aside', [['rename', [2]]], false, { target: 'old', new: 'new' }],
  ['taking the name', [['rename', [3]]], false, { target: 'old', new: 'new' }],
  ['taking the name, then putting the target back once', [['rename', [3, 4]]], false, { target: 'old', new: 'new' }],
  ['taking the name, and the target never goes back', [['rename', [3, ...Array.from({ length: 40 }, (_, i) => i + 4)]]], false, { 'target.replaced': 'old', new: 'new' }],
  ['removing the target moved aside', [['rm', [1]]], true, { target: 'new', 'target.replaced': 'old' }],
  ['taking the name, over the call budget', [['rename', [3], busy]], true, { target: 'new' }],
  ['moving the target aside, over the call budget', [['rename', [2], busy]], true, { target: 'new' }]
] as const)('a rename onto an open file that fails %s', (_name, faults, succeeds, after) => {
  it('keeps both files whole and answers every call', async () => {
    const on = await windows()
    await on.fs.promises.writeFile('target', 'old')
    await on.fs.promises.writeFile('new', 'new')
    const handle = await on.fs.promises.open('target', 'r')
    for (const [member, nth, error] of faults as ReadonlyArray<readonly [string, readonly number[], (() => Error)?]>) on.fail(member, [...nth], error)
    const failed = await rejectionOf(async () => { await on.fs.promises.rename('new', 'target') })
    expect(failed?.code).toBe(succeeds ? undefined : 'denied')
    expect(await onDisk(on)).toEqual(after)
    expect(await text(handle)).toBe('old')
    await handle.close()
    expect(on.rules.heldOpen()).toEqual([])
  }, 30_000)
})

describe('two renames at once', () => {
  it('both take one open target, and it holds the one made last', async () => {
    const on = await windows()
    await on.fs.promises.writeFile('target', 'old')
    await on.fs.promises.writeFile('one', 'one')
    await on.fs.promises.writeFile('two', 'two')
    const handle = await on.fs.promises.open('target', 'r')
    await Promise.all([on.fs.promises.rename('one', 'target'), on.fs.promises.rename('two', 'target')])
    const left = await onDisk(on)
    expect(Object.keys(left)).toEqual(['target'])
    expect(['one', 'two']).toContain(left.target)
    expect(await text(handle)).toBe('old')
    await handle.close()
    expect(on.rules.heldOpen()).toEqual([])
  })
})
