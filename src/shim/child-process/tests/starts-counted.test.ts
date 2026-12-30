// What a start counts for its page (../../wasix/tab-share.ts) is given back in every way a start can end: a page refuses programs
// once the count is full, so a start that never came to run may leave nothing in it.

import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { type ChildProcess, spawn } from '../index.js'
import type { InPageOption } from '../in-page-option.js'
import { type Tab, tabForStart } from '../../wasix/tab-share.js'
import { DATA, data, inPage, kernels, live, openPage, PROGRAM, removeSite, served, setUpSite, sha256 } from './support/program-site.js'

vi.mock('../../worker/launch-wasix.js', async (original) => ({
  ...await original<typeof import('../../worker/launch-wasix.js')>(),
  loadChildRuntime: () => undefined,
  createChildWorker: (await import('./support/program-site.js')).newKernel
}))

const realm = globalThis as unknown as Record<string | symbol, unknown>
const TAB = Symbol.for('orivon.wasix.tab')
/** Pages, mappings and Workers that are ending, as the page counts them. */
const counted = (): number[] => {
  const block = realm[TAB] as SharedArrayBuffer | undefined
  if (block === undefined) return [0, 0, 0]
  const words = new Int32Array(block)
  return [words[2] as number, words[3] as number, words[7] as number]
}

beforeAll(setUpSite, 60_000)
afterAll(removeSite)
beforeEach(async () => { await openPage(); realm['crossOriginIsolated'] = true })
afterEach(async () => {
  await vi.waitFor(() => { expect(live).toBe(0) }, 10_000)
  delete realm['crossOriginIsolated']
  delete realm[TAB]
  vi.unstubAllGlobals()
})

/** The codes of the starts that failed. */
const said: string[] = []
const over = async (child: ChildProcess): Promise<unknown[]> => {
  child.on('error', (error) => { said.push((error as Error & { code?: string }).code ?? '') })
  child.stdout?.resume()
  child.stderr?.resume()
  return await new Promise((resolve) => { child.on('close', (...how) => { resolve(how) }) })
}
const run = (option: InPageOption = inPage(), what = 'info'): ChildProcess =>
  spawn(PROGRAM, [DATA, what], { argv0: 'tool', env: {}, stdio: ['pipe', 'pipe', 'pipe', 'pipe'], inPage: option })
const allBack = async (): Promise<void> => { await vi.waitFor(() => { expect(counted()).toEqual([0, 0, 0]) }, 8000) }

it('one that ran', async () => {
  const child = run()
  const seen = new Promise<number[]>((resolve) => { child.on('spawn', () => { resolve(counted()) }) })
  expect(await over(child)).toEqual([0, null])
  expect((await seen)[0]).toBeGreaterThan(0)
  await allBack()
}, 20_000)

it('one whose files are not the listed ones', async () => {
  const wrong = [{ path: DATA, url: '/files/tool.data', sha256: sha256(new TextEncoder().encode('others')) }]
  await over(run(inPage(wrong)))
  await over(run({ ...inPage(), sha256: sha256(data) }))
  await allBack()
}, 20_000)

it('one that is killed while its files are read, and one as it is about to run', async () => {
  for (const wait of [0, 1, 3, 10, 30, 60, 100, 200]) {
    const child = run()
    setTimeout(() => { child.kill('SIGKILL') }, wait)
    await over(child)
  }
  await allBack()
}, 40_000)

it('one that is no program at all', async () => {
  served.set('/broken.wasm', data)
  const child = spawn('/broken.wasm', [], { env: {}, inPage: { sha256: sha256(data) } })
  await over(child)
  await allBack()
}, 20_000)

/** Leaves the page less room than `pages`, and more than 560 fewer. */
const fill = (pages: number): void => {
  const first = tabForStart(8) as Tab
  while (counted()[0] as number < new Int32Array(first.block)[0]! - pages) tabForStart(8)
}

it('one the page has no room for, which makes no Worker and says so as Linux does', async () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  fill(1800)
  const [made, before] = [kernels.length, counted()]
  said.length = 0
  // As many at once as a page may start: each is told, and none is counted.
  const ends = await Promise.all(Array.from({ length: 20 }, async () => await over(run())))
  expect(new Set(ends.map(([code]) => code))).toEqual(new Set([-12]))
  expect(said).toEqual(Array.from({ length: 20 }, () => 'ENOMEM'))
  expect(kernels.length).toBe(made)
  await vi.waitFor(() => { expect(counted()).toEqual(before) }, 8000)
  expect(warned).toHaveBeenCalled()
  warned.mockRestore()
}, 30_000)

it('many at once where the page has room for two, each of which runs once others are over', async () => {
  fill(3800)
  const [before, most] = [counted(), { live: 0 }]
  said.length = 0
  const look = setInterval(() => { most.live = Math.max(most.live, live) }, 5)
  const ends = await Promise.all(Array.from({ length: 12 }, async () => await over(run())))
  clearInterval(look)
  expect([said, new Set(ends.map(([code]) => code))]).toEqual([[], new Set([0])])
  expect(most.live).toBeLessThan(10)
  await vi.waitFor(() => { expect(counted()).toEqual(before) }, 8000)
}, 60_000)
