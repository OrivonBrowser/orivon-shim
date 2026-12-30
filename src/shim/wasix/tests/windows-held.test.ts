// Windows refuses to move, remove, make or open a file that somebody has open: another program of the site, or one that looks at every
// new file. A program is told nothing of it where it passes, and where it stays only what Linux could not do either. The disk words its
// refusals as the browser does: `denied`, with no errno.

import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { StoreFs } from '../../fs/link-store.js'
import { Oflags } from '../../wasi/preview1/flags.js'
import type { Call } from '../kernel/types.js'
import { errnoIn, errnoOf } from '../kernel/vfs/errno.js'
import { makeDirectory, removeDirectory, renamePath, unlinkFile } from '../kernel/vfs/names.js'
import { openPath } from '../kernel/vfs/open.js'
import { Vfs } from '../kernel/vfs/vfs.js'

let disk: RealDiskFs | undefined
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await disk?.cleanup()
  disk = undefined
})

const noCall = undefined as unknown as Call
const READ = 2n
const WRITE = 64n
const denied = (): Error => Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'denied' })
const wait = async (ms: number): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, ms) }) }

type Hold = 'shared' | 'alone'

/** `takes`: how many ms each call that opens or renames is on its way, there and back. */
async function start (platform = 'Win32', takes = 0) {
  vi.stubGlobal('navigator', { platform })
  const made = await createRealDiskFs()
  disk = made
  const { fs } = made.orivon as { fs: StoreFs }
  /** What the family has open, and what somebody else has: `alone` lets nobody move or remove it either. */
  const open = new Map<object, string>()
  const others = new Map<string, Hold>()
  let refusals = 0
  const refuse = (): never => { refusals++; throw denied() }
  const vfs = new Vfs({
    ...fs,
    open: async (path, flags) => {
      if (takes > 0) await wait(takes)
      if (others.get(path) === 'alone') refuse()
      const handle = await fs.open(path, flags)
      open.set(handle, path)
      if (takes > 0) await wait(takes)
      const close = handle.close.bind(handle)
      // A handle on its way to be closed is open to the system, and to nobody here.
      return Object.assign(handle, { close: async () => { await wait(3); open.delete(handle); await close() } })
    },
    rm: async (path, options) => {
      if (others.get(path) === 'alone') refuse()
      await fs.rm(path, options)
    },
    rename: async (from, to) => {
      if (takes > 0) await wait(takes)
      if (others.has(to) || [...open.values()].includes(to) || others.get(from) === 'alone') refuse()
      await fs.rename(from, to)
      for (const [handle, path] of open) if (path === from) open.set(handle, to)
      const hold = others.get(from)
      if (hold !== undefined) { others.delete(from); others.set(to, hold) }
    }
  } as StoreFs)
  const at = async (path: string, oflags = 0, rights = READ) => await openPath(vfs, noCall, { base: '/', path, follow: true, oflags, rights, fdflags: 0 })
  return {
    vfs,
    root: made.root,
    others,
    at,
    refused: () => refusals,
    rename: async (from: string, to: string) => { await renamePath(vfs, noCall, '/', from, '/', to) },
    text: async (path: string) => await readFile(join(made.root, path), 'utf8'),
    names: async () => (await readdir(made.root)).filter((name) => !name.startsWith('.orivon')).sort()
  }
}

const errnoOfFailed = async (run: Promise<unknown>): Promise<number | undefined> => await run.then(() => undefined, errnoIn)

describe('a file somebody else has open on Windows', () => {
  it('is renamed over once it is closed', async () => {
    const { rename, others, root, text, names, refused } = await start()
    await writeFile(join(root, 'to'), 'old')
    await writeFile(join(root, 'from'), 'new')
    others.set('to', 'alone')
    setTimeout(() => { others.delete('to') }, 200)
    await rename('from', 'to')
    expect(refused()).toBeGreaterThan(1)
    expect(await text('to')).toBe('new')
    expect(await names()).toEqual(['to'])
  })

  it('is moved aside where it stays open, before a program would notice', async () => {
    const { rename, others, root, text } = await start()
    await writeFile(join(root, 'to'), 'old')
    await writeFile(join(root, 'from'), 'new')
    others.set('to', 'shared')
    const before = performance.now()
    await rename('from', 'to')
    expect(performance.now() - before).toBeLessThan(800)
    expect(await text('to')).toBe('new')
  })

  it('is waited for where a busy computer has it for longer than a second, which is told', async () => {
    const { rename, others, root, text, names } = await start()
    const told = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await writeFile(join(root, 'to'), 'old')
    await writeFile(join(root, 'from'), 'new')
    others.set('from', 'alone')
    setTimeout(() => { others.delete('from') }, 2500)
    await rename('from', 'to')
    expect(await text('to')).toBe('new')
    expect(await names()).toEqual(['to'])
    expect(told.mock.calls.map(([line]) => String(line))).toEqual([expect.stringMatching(/refused rename from to to for \d{4} ms \(1\d tries\).*done now$/)])
  })

  it('refuses the rename of a folder over a folder after a second', async () => {
    const { rename, others, vfs } = await start()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await makeDirectory(vfs, noCall, '/', 'from')
    await makeDirectory(vfs, noCall, '/', 'to')
    others.set('to', 'alone')
    const before = performance.now()
    expect(await errnoOfFailed(rename('from', 'to'))).toBe(errnoOf('EACCES'))
    expect(performance.now() - before).toBeLessThan(5000)
  })

  it('refuses the rename where nobody may move it for half a minute, and both files stay', async () => {
    const { rename, others, root, names, text } = await start()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    // The waits alone are cut short.
    const real = setTimeout
    vi.stubGlobal('setTimeout', (run: () => void, ms: number) => real(run, ms / 50))
    await writeFile(join(root, 'to'), 'old')
    await writeFile(join(root, 'from'), 'new')
    others.set('to', 'alone')
    expect(await errnoOfFailed(rename('from', 'to'))).toBe(errnoOf('EACCES'))
    expect(await names()).toEqual(['from', 'to'])
    expect(await text('to')).toBe('old')
  })

  it.each([
    ['unlink', async ({ vfs }: Awaited<ReturnType<typeof start>>) => { await unlinkFile(vfs, noCall, '/', 'f') }],
    ['open to write', async ({ at }: Awaited<ReturnType<typeof start>>) => { await (await at('f', 0, WRITE)).release() }],
    ['open to empty', async ({ at }: Awaited<ReturnType<typeof start>>) => { await (await at('f', Oflags.CREAT | Oflags.TRUNC, WRITE)).release() }]
  ] as const)('%s waits for it', async (_, run) => {
    const on = await start()
    await writeFile(join(on.root, 'f'), 'old')
    on.others.set('f', 'alone')
    setTimeout(() => { on.others.delete('f') }, 50)
    await run(on)
    expect(on.refused()).toBeGreaterThan(1)
  })

  it('rmdir waits for a folder', async () => {
    const { vfs, others, names } = await start()
    await makeDirectory(vfs, noCall, '/', 'd')
    others.set('d', 'alone')
    setTimeout(() => { others.delete('d') }, 50)
    await removeDirectory(vfs, noCall, '/', 'd')
    expect(await names()).toEqual([])
  })
})

it('a name replaced over and over is never missing to who opens it, and every rename is made', async () => {
  const { rename, root, at, names, refused } = await start()
  await writeFile(join(root, 'to'), '000')
  let done = false
  const seen: string[] = []
  const reading = (async () => {
    while (!done) {
      const file = await at('to')
      seen.push(new TextDecoder().decode(await file.read(noCall, 10)))
      await file.release()
    }
  })()
  for (let turn = 1; turn <= 100; turn++) {
    const file = await at('from', Oflags.CREAT | Oflags.TRUNC, WRITE)
    await file.write(noCall, new TextEncoder().encode(String(turn).padStart(3, '0')))
    await file.release()
    await rename('from', 'to')
  }
  done = true
  await reading
  expect(refused()).toBeGreaterThan(5)
  expect(seen.filter((text) => text.length !== 3)).toEqual([])
  expect(seen).toEqual([...seen].sort())
  expect(await names()).toEqual(['to'])
}, 30_000)

it('a rename has its turn however often the family opens the name, each call taking as long as on a busy computer', async () => {
  const { rename, root, at, refused } = await start('Win32', 4)
  await writeFile(join(root, 'to'), '000')
  let done = false
  const reader = async (): Promise<void> => {
    while (!done) {
      const file = await at('to')
      await file.read(noCall, 10)
      await file.release()
    }
  }
  const reading = [reader(), reader(), reader()]
  let most = 0
  for (let turn = 1; turn <= 40; turn++) {
    await (await at('from', Oflags.CREAT | Oflags.TRUNC, WRITE)).release()
    const was = refused()
    await rename('from', 'to')
    most = Math.max(most, refused() - was)
  }
  done = true
  await Promise.all(reading)
  // Asked again and again beside the others, one of these takes six tries, and is had by moving the file aside.
  expect(refused()).toBeGreaterThan(10)
  expect(most).toBeLessThan(5)
}, 60_000)

it.each(['Linux x86_64', 'MacIntel'])('a refusal on %s is the answer, at once', async (platform) => {
  const { rename, others, root, vfs, refused } = await start(platform)
  await writeFile(join(root, 'to'), 'old')
  await writeFile(join(root, 'from'), 'new')
  others.set('to', 'alone')
  expect(await errnoOfFailed(rename('from', 'to'))).toBe(errnoOf('EACCES'))
  expect(refused()).toBe(1)
  expect(await errnoOfFailed(unlinkFile(vfs, noCall, '/', 'to'))).toBe(errnoOf('EACCES'))
  expect(refused()).toBe(2)
})

it('a file nobody may write is refused at once on Windows', async () => {
  vi.stubGlobal('navigator', { platform: 'Win32' })
  const made = await createRealDiskFs()
  disk = made
  await writeFile(join(made.root, 'f'), 'x')
  const { fs } = made.orivon as { fs: StoreFs }
  let asked = 0
  const vfs = new Vfs({
    ...fs,
    stat: async (path) => ({ ...await fs.stat(path), mode: 0o444 }),
    open: async (path, flags) => {
      if (flags === 'r') return await fs.open(path, flags)
      asked++
      throw denied()
    }
  } as StoreFs)
  expect(await errnoOfFailed(openPath(vfs, noCall, { base: '/', path: 'f', follow: true, oflags: 0, rights: WRITE, fdflags: 0 }))).toBe(errnoOf('EACCES'))
  expect(asked).toBeLessThanOrEqual(1)
})
