// A listing that reads kinds (`readdir` with `withFileTypes`, `opendir`, `glob`) stats every entry, and the browser holds an
// origin to a budget of control calls: a token bucket of 200, refilled at 100 a second, then a `limit` refusal. A listing of
// a large folder meets it in one call. Node answers the real kinds whatever the folder's size, so the shim waits for the
// budget instead of reading a refused stat as an entry of no kind.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { DirectoryHandle, FileStat } from '../../../contracts/handles.js'
import type { NodeDirent } from '../stats.js'
import { createFakeDirectoryHandle } from '../../tests/support/fake-directory-handle.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')
type Promises = typeof import('../promises.js')

const BURST = 200
const REFILL_PER_MS = 0.1

interface Spec { readonly dir?: readonly string[], readonly gone?: boolean, readonly fails?: string }

interface Broker {
  /** The fake `orivon.fs`: a tree of folders and files behind the origin's token bucket. */
  readonly orivon: Orivon
  /** Calls the bucket admitted, and refused. */
  readonly admitted: () => number
  readonly refused: () => number
  /** Makes every stat past the first `count` a refusal that never clears. */
  readonly jamStatsAfter: (count: number) => void
}

function refusal (): Error {
  return Object.assign(new Error('this origin is calling too frequently; wait and retry'), { name: 'OrivonError', code: 'limit' })
}

function failure (code: string, platformCode?: string): Error {
  return Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code, platformCode })
}

/** The origin's budget: a token bucket that admits a call while it holds a token and refuses it with `limit` otherwise. */
function createBucket (): { spend: () => void, refuse: () => void, admitted: () => number, refused: () => number } {
  let tokens = BURST
  let last = Date.now()
  let admitted = 0
  let refused = 0
  return {
    spend: () => {
      const now = Date.now()
      tokens = Math.min(BURST, tokens + (now - last) * REFILL_PER_MS)
      last = now
      if (tokens < 1) { refused += 1; throw refusal() }
      tokens -= 1
      admitted += 1
    },
    refuse: () => { refused += 1 },
    admitted: () => admitted,
    refused: () => refused
  }
}

const folderStat: FileStat = { size: 0, isFile: false, isDirectory: true, mtimeMs: 0 }
const fileStat: FileStat = { size: 7, isFile: true, isDirectory: false, mtimeMs: 0 }

/**
 * `tree` maps a folder to its entries' names; a name that is itself a key is a folder, any other a file, except
 * what `special` says: `gone` is listed but missing when stat-ed, `fails` names the broker's code its stat answers with.
 */
function budgetedBroker (tree: Readonly<Record<string, readonly string[]>>, special: Readonly<Record<string, Spec>> = {}): Broker {
  const bucket = createBucket()
  let jamAt = Infinity
  let stats = 0
  const fs = {
    readdir: async (path: string): Promise<readonly string[]> => {
      bucket.spend()
      const names = tree[path]
      if (names === undefined) throw failure('notFound', 'ENOENT')
      return names
    },
    stat: async (path: string): Promise<FileStat> => {
      if (stats >= jamAt) { bucket.refuse(); throw refusal() }
      bucket.spend()
      stats += 1
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.'
      const name = path.slice(path.lastIndexOf('/') + 1)
      const kind = special[path]
      if (kind?.gone === true) throw failure('notFound', 'ENOENT')
      if (kind?.fails !== undefined) throw failure(kind.fails)
      if (path in tree) return folderStat
      if (tree[parent]?.includes(name) === true) return fileStat
      throw failure('notFound', 'ENOENT')
    }
  }
  return {
    orivon: { fs } as unknown as Orivon,
    admitted: bucket.admitted,
    refused: bucket.refused,
    jamStatsAfter: (count) => { jamAt = count }
  }
}

/** `count` names that are folders (every third) and files (the rest), and the tree that holds them. */
function wideFolder (count: number): { tree: Record<string, string[]>, names: string[] } {
  const names = Array.from({ length: count }, (_, index) => (index % 3 === 0 ? `dir${String(index)}` : `file${String(index)}`))
  const tree: Record<string, string[]> = { big: names }
  for (const name of names) if (name.startsWith('dir')) tree[`big/${name}`] = []
  return { tree, names }
}

/** Runs `promise` to its end under fake timers, a little time at a time. */
async function finished<T> (promise: Promise<T>): Promise<PromiseSettledResult<T>> {
  let result: PromiseSettledResult<T> | undefined
  void promise.then((value) => { result = { status: 'fulfilled', value } }, (reason: unknown) => { result = { status: 'rejected', reason } })
  for (let step = 0; step < 4000 && result === undefined; step += 1) await vi.advanceTimersByTimeAsync(50)
  if (result === undefined) throw new Error('the call never finished')
  return result
}

async function loadWith (broker: Broker): Promise<{ fs: Fs, promises: Promises }> {
  ;(globalThis as GlobalWithOrivon).orivon = broker.orivon
  return { fs: await import('../fs.js'), promises: await import('../promises.js') }
}

beforeEach(() => { vi.useFakeTimers() })

afterEach(() => {
  vi.useRealTimers()
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

describe('a listing of kinds against the origin\'s call budget', () => {
  it('answers every kind of a folder of 1,000 entries, though the budget runs out in the middle', async () => {
    const { tree, names } = wideFolder(1000)
    const broker = budgetedBroker(tree)
    const { promises } = await loadWith(broker)
    const done = await finished(promises.readdir('big', { withFileTypes: true }))
    expect(done.status).toBe('fulfilled')
    const entries = (done as PromiseFulfilledResult<readonly NodeDirent[]>).value
    expect(entries.map((entry) => entry.name)).toEqual(names)
    for (const entry of entries) {
      const folder = entry.name.startsWith('dir')
      expect([entry.name, entry.isDirectory(), entry.isFile()]).toEqual([entry.name, folder, !folder])
    }
    // The bucket did refuse calls: the kinds are right because the shim waited, not because the folder fit.
    expect(broker.refused()).toBeGreaterThan(0)
  })

  it('stats a bounded number of entries at a time', async () => {
    const { tree } = wideFolder(300)
    const broker = budgetedBroker(tree)
    let running = 0
    let most = 0
    const stat = broker.orivon.fs.stat
    ;(broker.orivon.fs as { stat: typeof stat }).stat = async (path) => {
      running += 1
      most = Math.max(most, running)
      try { return await stat(path) } finally { running -= 1 }
    }
    const { promises } = await loadWith(broker)
    expect((await finished(promises.readdir('big', { withFileTypes: true }))).status).toBe('fulfilled')
    expect(most).toBeLessThanOrEqual(32)
    expect(most).toBeGreaterThan(1)
  })

  it('asks the same of the callback form, which reads kinds the same way', async () => {
    const { tree } = wideFolder(450)
    const { fs } = await loadWith(budgetedBroker(tree))
    const answer = new Promise<unknown[]>((resolve) => { fs.readdir('big', { withFileTypes: true }, (...args: unknown[]) => { resolve(args) }) })
    const done = await finished(answer)
    expect(done.status).toBe('fulfilled')
    const [error, entries] = (done as PromiseFulfilledResult<unknown[]>).value as [unknown, Array<{ isDirectory: () => boolean }>]
    expect(error).toBeNull()
    expect(entries.filter((entry) => entry.isDirectory())).toHaveLength(150)
  })

  it('walks every folder of `opendir` with `recursive`, over a tree larger than the budget', async () => {
    // 40 folders, each with 12 files and a folder of its own: the budget is spent before the inner folders' kinds are read.
    const tree: Record<string, string[]> = { top: [] }
    for (let index = 0; index < 40; index += 1) {
      const folder = `top/d${String(index)}`
      tree.top?.push(`d${String(index)}`)
      tree[folder] = [...Array.from({ length: 12 }, (_, file) => `f${String(file)}`), 'sub']
      tree[`${folder}/sub`] = ['deep']
    }
    const broker = budgetedBroker(tree)
    const { promises } = await loadWith(broker)
    const walk = (async () => {
      const seen: string[] = []
      for await (const entry of await promises.opendir('top', { recursive: true })) seen.push(`${entry.parentPath}/${entry.name}`)
      return seen
    })()
    const done = await finished(walk)
    expect(done.status).toBe('fulfilled')
    const seen = (done as PromiseFulfilledResult<string[]>).value
    // The 40 folders, their 12 files and inner folder each, and the file in every inner folder.
    expect(seen).toHaveLength(40 + 40 * 13 + 40)
    for (let index = 0; index < 40; index += 1) expect(seen).toContain(`top/d${String(index)}/sub/deep`)
    expect(broker.refused()).toBeGreaterThan(0)
  })

  it('finds every file with `glob` over a tree larger than the budget', async () => {
    const tree: Record<string, string[]> = { top: [] }
    for (let index = 0; index < 40; index += 1) {
      const folder = `top/d${String(index)}`
      tree.top?.push(`d${String(index)}`)
      tree[folder] = [...Array.from({ length: 10 }, (_, file) => `f${String(file)}.txt`), 'sub']
      tree[`${folder}/sub`] = ['deep.txt']
    }
    const broker = budgetedBroker(tree)
    const { promises } = await loadWith(broker)
    const found = (async () => {
      const paths: string[] = []
      for await (const path of promises.glob('top/**/*.txt')) paths.push(String(path))
      return paths
    })()
    const done = await finished(found)
    expect(done.status).toBe('fulfilled')
    expect((done as PromiseFulfilledResult<string[]>).value).toHaveLength(40 * 10 + 40)
    expect(broker.refused()).toBeGreaterThan(0)
  })
})

describe('a picked folder against the origin\'s call budget', () => {
  it('answers every kind of a folder of 1,000 entries', async () => {
    const registry = await import('../../../shim-electron/picked-paths.js')
    const promises = await import('../promises.js')
    const fake = createFakeDirectoryHandle()
    for (let index = 0; index < 500; index += 1) {
      fake.put(`file${String(index)}`, 'x')
      fake.put(`dir${String(index)}/inner`, 'x')
    }
    const bucket = createBucket()
    const stat = fake.handle.stat
    const handle: DirectoryHandle = { ...fake.handle, stat: async (path) => { bucket.spend(); return await stat(path) } }
    const root = registry.registerPickedDirectory(handle)
    const done = await finished(promises.readdir(root, { withFileTypes: true }))
    expect(done.status).toBe('fulfilled')
    const entries = (done as PromiseFulfilledResult<readonly NodeDirent[]>).value
    expect(entries).toHaveLength(1000)
    for (const entry of entries) expect([entry.name, entry.isDirectory()]).toEqual([entry.name, entry.name.startsWith('dir')])
    expect(bucket.refused()).toBeGreaterThan(0)
  })
})

describe('a stat of a listed entry that does not answer a kind', () => {
  it('reads an entry that vanished since the listing as neither a file nor a folder, as before', async () => {
    const broker = budgetedBroker({ big: ['kept', 'gone', 'dir'], 'big/dir': [] }, { 'big/gone': { gone: true } })
    const { promises } = await loadWith(broker)
    const done = await finished(promises.readdir('big', { withFileTypes: true }))
    expect(done.status).toBe('fulfilled')
    const entries = (done as PromiseFulfilledResult<readonly NodeDirent[]>).value
    const kinds = Object.fromEntries(entries.map((entry) => [entry.name, [entry.isFile(), entry.isDirectory()]]))
    expect(kinds).toEqual({ kept: [true, false], gone: [false, false], dir: [false, true] })
  })

  it('fails the listing with the stat\'s own error when the browser refuses it for another reason', async () => {
    const broker = budgetedBroker({ big: ['kept', 'locked'] }, { 'big/locked': { fails: 'denied' } })
    const { promises } = await loadWith(broker)
    const done = await finished(promises.readdir('big', { withFileTypes: true }))
    expect(done.status).toBe('rejected')
    const error = (done as PromiseRejectedResult).reason as { code?: string, syscall?: string, path?: string }
    expect(error.code).toBe('denied')
    expect(error.syscall).toBe('lstat')
    expect(error.path).toBe('big/locked')
  })

  it('fails the listing with a coded error, never a kindless entry, when the refusal never clears', async () => {
    const { tree } = wideFolder(1000)
    const broker = budgetedBroker(tree)
    const { promises } = await loadWith(broker)
    broker.jamStatsAfter(10)
    const done = await finished(promises.readdir('big', { withFileTypes: true }))
    expect(done.status).toBe('rejected')
    const error = (done as PromiseRejectedResult).reason as { code?: string, orivonCode?: string, message?: string }
    expect(error.code).toBe('limit')
    expect(error.message).toContain('too frequently')
  })

  it('stops asking about the entries still waiting once one has failed for good', async () => {
    const { tree } = wideFolder(1000)
    const broker = budgetedBroker(tree)
    const { promises } = await loadWith(broker)
    broker.jamStatsAfter(10)
    expect((await finished(promises.readdir('big', { withFileTypes: true }))).status).toBe('rejected')
    await vi.advanceTimersByTimeAsync(60_000)
    // The 32 stats in flight were each refused once, and the one whose turn it was asked again thirteen times; the stats
    // waiting for their turn gave it back (a few asked once more before the failure reached them), and the other 950
    // names were never asked. Thirty-two stats each asking fourteen times would be 448.
    expect(broker.refused()).toBeLessThan(64)
  })
})

describe('listings and the app\'s own calls sharing the origin\'s call budget', () => {
  type Listed = readonly NodeDirent[]

  function everyKindRight (settled: ReadonlyArray<PromiseSettledResult<Listed>>): void {
    for (const each of settled) {
      expect(each.status).toBe('fulfilled')
      for (const entry of (each as PromiseFulfilledResult<Listed>).value) expect([entry.name, entry.isDirectory()]).toEqual([entry.name, entry.name.startsWith('d')])
    }
  }

  for (const [listings, size] of [[4, 250], [20, 100], [64, 50]] as const) {
    it(`answers every kind of ${String(listings)} listings of ${String(size)} entries running at once`, async () => {
      const tree: Record<string, string[]> = {}
      for (let listing = 0; listing < listings; listing += 1) {
        const names = Array.from({ length: size }, (_, index) => (index % 3 === 0 ? `d${String(index)}` : `f${String(index)}`))
        tree[`L${String(listing)}`] = names
        for (const name of names) if (name.startsWith('d')) tree[`L${String(listing)}/${name}`] = []
      }
      const { promises } = await loadWith(budgetedBroker(tree))
      const all = Promise.allSettled(Array.from({ length: listings }, async (_, listing) => await promises.readdir(`L${String(listing)}`, { withFileTypes: true })))
      const done = await finished(all)
      expect(done.status).toBe('fulfilled')
      everyKindRight((done as PromiseFulfilledResult<Array<PromiseSettledResult<Listed>>>).value)
    })
  }

  it('lets none of 400 stats of the app fail while a listing of 3,000 entries waits for the budget', async () => {
    const { tree } = wideFolder(3000)
    const { promises } = await loadWith(budgetedBroker(tree))
    const started = Date.now()
    const listing = promises.readdir('big', { withFileTypes: true })
    const stats = Promise.allSettled(Array.from({ length: 400 }, async (_, index) => await promises.stat(`big/file${String(index * 3 + 1)}`)))
    const done = await finished(Promise.all([listing, stats]).then(([entries, settled]) => ({ entries, settled })))
    expect(done.status).toBe('fulfilled')
    const { entries, settled } = (done as PromiseFulfilledResult<{ entries: Listed, settled: Array<PromiseSettledResult<unknown>> }>).value
    expect(settled.filter((each) => each.status === 'rejected')).toHaveLength(0)
    expect(entries).toHaveLength(3000)
    // 3,400 calls against a bucket of 200 refilled at 100 a second take about 32 seconds: the line wastes none of the budget.
    expect(Date.now() - started).toBeLessThan(34_000)
  })

  it('lets a call that is admitted after a refusal run on without holding the calls refused behind it', async () => {
    const { tree } = wideFolder(250)
    const broker = budgetedBroker(tree)
    // The first 200 calls spend the bucket; a read is then refused, let in a moment later, and takes ten seconds.
    const brokerFs = broker.orivon.fs as unknown as { readFile: () => Promise<Uint8Array>, stat: (path: string) => Promise<FileStat> }
    const stat = brokerFs.stat
    brokerFs.readFile = async () => { await stat('big/file1'); await new Promise((resolve) => setTimeout(resolve, 10_000)); return new Uint8Array(1) }
    const { promises } = await loadWith(broker)
    await finished(Promise.all(Array.from({ length: 200 }, async () => await promises.stat('big/file1'))))
    const finishedAt: Record<string, number> = {}
    const started = Date.now()
    const read = promises.readFile('big/file1').then(() => { finishedAt['read'] = Date.now() - started })
    await vi.advanceTimersByTimeAsync(100)
    const stats = Promise.all(Array.from({ length: 5 }, async () => await promises.stat('big/file1'))).then(() => { finishedAt['stats'] = Date.now() - started })
    await finished(stats)
    await finished(read)
    expect(finishedAt['stats']).toBeLessThan(1000)
    expect(finishedAt['read']).toBeGreaterThanOrEqual(10_000)
  })

  it('fails every call, within the schedule of the first, when the limiter never admits another', async () => {
    const { tree } = wideFolder(100)
    const broker = budgetedBroker(tree)
    const { promises } = await loadWith(broker)
    broker.jamStatsAfter(0)
    const started = Date.now()
    const settled = Promise.allSettled(Array.from({ length: 20 }, async (_, index) => await promises.stat(`big/file${String(index * 3 + 1)}`)))
    const done = await finished(settled)
    expect(done.status).toBe('fulfilled')
    const results = (done as PromiseFulfilledResult<Array<PromiseSettledResult<unknown>>>).value
    expect(results.map((each) => (each as PromiseRejectedResult).reason?.code)).toEqual(Array.from({ length: 20 }, () => 'limit'))
    // One call goes through its thirteen pauses (about 4.4 s); the 19 refused before it ask once more and fail.
    expect(Date.now() - started).toBeLessThan(6000)
  })

  it('refuses a guarded call made from inside a guarded call, which could never be answered', async () => {
    await loadWith(budgetedBroker(wideFolder(3).tree))
    const { guarded } = await import('../paths.js')
    await expect(guarded(async () => await guarded(async () => 1))).rejects.toThrow(/inside a guarded call/)
  })
})
