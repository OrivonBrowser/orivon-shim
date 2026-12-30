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

// One that lasts: what the system refuses for a moment is asked again (wasix/tests/windows-held.test.ts).
const refusal = (): Error => Object.assign(new Error('fs is not granted to this origin'), { code: 'denied' })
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

/** `new` renamed onto `target`, which is held open: rename 1 is refused, 2 finds `new` free, 3 moves the target aside, 4 takes its name, 5 puts it back. */
describe.each([
  ['finding the new file held', [['rename', [2]]], false, { target: 'old', new: 'new' }],
  ['moving the target aside', [['rename', [3]]], false, { target: 'old', new: 'new' }],
  ['taking the name', [['rename', [4]]], false, { target: 'old', new: 'new' }],
  ['taking the name, then putting the target back once', [['rename', [4, 5]]], false, { target: 'old', new: 'new' }],
  ['taking the name, and the target never goes back', [['rename', [4, ...Array.from({ length: 40 }, (_, i) => i + 5)]]], false, { 'target.replaced': 'old', new: 'new' }],
  ['removing the target moved aside', [['rm', [1]]], true, { target: 'new', 'target.replaced': 'old' }],
  ['taking the name, over the call budget', [['rename', [4], busy]], true, { target: 'new' }],
  ['finding the new file free, over the call budget', [['rename', [2], busy]], true, { target: 'new' }],
  ['moving the target aside, over the call budget', [['rename', [3], busy]], true, { target: 'new' }]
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

/** The folder `d`, with `d/f` held open, renamed to `e`: rename 1 is refused, the file is given back, 2 moves the folder. */
describe.each([
  ['moving the folder', (on: Windows) => { on.fail('rename', [2]) }, false],
  ['moving the folder, over the call budget', (on: Windows) => { on.fail('rename', [2], busy) }, true],
  ['opening the file again, over the call budget', (on: Windows) => { on.fail('open', [1], busy) }, true],
  ['opening the file again', (on: Windows) => { on.fail('open', [1]) }, true],
  ['closing the file to give it back', () => {}, true]
] as const)('a folder rename that fails %s', (name, arrange, succeeds) => {
  it('answers the calls waiting on the open file and leaves it whole', async () => {
    const on = await windows()
    await on.fs.promises.mkdir('d')
    await on.fs.promises.writeFile('d/f', 'old')
    if (name === 'closing the file to give it back') {
      const open = on.files.open as Member
      let first = true
      on.files.open = async (...args) => {
        const handle = await open(...args) as { close: () => Promise<void> }
        if (!first) return handle
        first = false
        return Object.assign(Object.create(handle) as object, { close: async () => { await handle.close(); throw refusal() } })
      }
    }
    const handle = await on.fs.promises.open('d/f', 'r')
    arrange(on)
    const renamed = rejectionOf(async () => { await on.fs.promises.rename('d', 'e') })
    const read = rejectionOf(async () => { await text(handle) })
    const failed = await renamed
    await read
    const closingFails = name === 'closing the file to give it back'
    expect(failed === undefined).toBe(succeeds && !closingFails)
    expect(await onDisk(on)).toEqual(failed === undefined ? { 'e/f': 'old' } : { 'd/f': 'old' })
    await rejectionOf(async () => { await text(handle) })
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

  it('of a folder and of the one it is in, leave the open file whole and readable, whichever is carried out first', async () => {
    const on = await windows()
    await on.fs.promises.mkdir('a/b', { recursive: true })
    await on.fs.promises.writeFile('a/b/f', 'old')
    const handle = await on.fs.promises.open('a/b/f', 'r')
    const both = Promise.allSettled([on.fs.promises.rename('a/b', 'a/c'), on.fs.promises.rename('a', 'z')])
    const read = text(handle)
    const [inner, outer] = await both
    expect(await read).toBe('old')
    // Node promises no order between two calls made at once: with the outer one first, the inner has nothing to rename.
    expect(outer.status).toBe('fulfilled')
    if (inner.status === 'rejected') expect(inner.reason).toMatchObject({ code: 'ENOENT' })
    expect(await onDisk(on)).toEqual({ [inner.status === 'fulfilled' ? 'z/c/f' : 'z/b/f']: 'old' })
    expect(await text(handle)).toBe('old')
    await handle.close()
    expect(on.rules.heldOpen()).toEqual([])
  })

  it('does not open again a file the app closes while its folder moves', async () => {
    const on = await windows()
    await on.fs.promises.mkdir('d')
    await on.fs.promises.writeFile('d/f', 'old')
    const handle = await on.fs.promises.open('d/f', 'r')
    const renamed = on.fs.promises.rename('d', 'e')
    const real = on.files.rename as Member
    let closing: Promise<void> | undefined
    let calls = 0
    on.files.rename = async (...args) => {
      calls += 1
      if (calls === 2) closing = handle.close()
      return await real(...args)
    }
    await renamed
    await closing
    expect(on.rules.heldOpen()).toEqual([])
    expect(await onDisk(on)).toEqual({ 'e/f': 'old' })
  })
})

describe('what a rename gives back, it takes back without waiting on the calls that wait for it', () => {
  it('closes both sides of a file closed while its folder moves, in a Worker', async () => {
    vi.stubGlobal('navigator', { platform: 'Win32' })
    const on = await loadShim('worker')
    const twin = (globalThis as unknown as { orivon: Record<symbol, { fs: { open: (path: string, flags: string) => { close: () => void } } }> }).orivon[Symbol.for('orivon.synchronous')]!.fs
    const open = twin.open
    let held = 0
    twin.open = (path, flags) => {
      const file = open(path, flags)
      held += 1
      return { ...file, close: () => { held -= 1; file.close() } }
    }
    const files = (globalThis as unknown as { orivon: { fs: Record<string, Member> } }).orivon.fs
    windowsRules(files as never)
    await on.fs.promises.mkdir('d')
    await on.fs.promises.writeFile('d/f', 'old')
    const handle = await on.fs.promises.open('d/f', 'r')
    const real = files.rename as Member
    let closing: Promise<void> | undefined
    let calls = 0
    files.rename = async (...args) => {
      calls += 1
      if (calls === 2) closing = handle.close()
      return await real(...args)
    }
    await on.fs.promises.rename('d', 'e')
    await closing
    expect(held).toBe(0)
  })

  it('opens a picked file again while every place for a call is held by one waiting for it', async () => {
    vi.stubGlobal('navigator', { platform: 'Win32' })
    const on = await loadShim()
    const { registerPickedDirectory } = await import('../../../shim-electron/picked-paths.js')
    const { directoryHandle } = await import('../../../shim-electron/tests/support/disk-handles.js')
    const { mkdir, writeFile } = await import('node:fs/promises')
    const theirs = join(on.disk.root, 'theirs')
    await mkdir(join(theirs, 'd'), { recursive: true })
    await writeFile(join(theirs, 'd/f'), 'old')
    const folder = directoryHandle(theirs)
    windowsRules(folder)
    const root = registerPickedDirectory(folder)
    const handle = await on.fs.promises.open(`${root}/d/f`, 'r')
    const renamed = on.fs.promises.rename(`${root}/d`, `${root}/e`)
    const reads = Array.from({ length: 300 }, async () => await text(handle))
    await renamed
    expect(new Set(await Promise.all(reads))).toEqual(new Set(['old']))
    await handle.close()
  }, 30_000)
})
