// Random programs of file calls whose names differ by case alone, on Linux's disk and on one that folds case: every answer,
// and what is left on the disk, is the same. Two realms share the disk, as a page and its Worker do, and take turns.

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { type Disk, foldingDisk } from '../../tests/support/folding-disk.js'
import { type Calls, forgetClock, realms } from './support/cased-page.js'

const RUNS = Number(process.env['ORIVON_CASED_RUNS'] ?? 400)
const STEPS = 24
const NAMES = ['a', 'A', 'ab', 'aB', 'AB', 'dir', 'Dir', '\u00e9', '\u00c9', 'e\u0301', 'aux.c', 'AUX.C']

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); forgetClock() })

/** Numbers that a seed gives again. */
function numbers (seed: number): (below: number) => number {
  let state = seed >>> 0
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below
  }
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

/** One step of a program: what it asks, and the answer as text. */
function step (next: (below: number) => number, nth: number): { readonly said: string, readonly run: (fs: Calls) => unknown } {
  const name = (): string => NAMES[next(NAMES.length)] as string
  const path = (): string => ['d', 'd/dir', 'd/Dir', 'd/a'][next(8)] === undefined ? `d/${name()}` : `${['d', 'd/dir', 'd/Dir', 'd/a'][next(4)] as string}/${name()}`
  const at = path()
  const to = path()
  const content = bytes(`${String(nth)} ${at}`)
  const text = (value: Uint8Array): string => new TextDecoder().decode(value)
  const written = (flags: string) => async (fs: Calls): Promise<string> => {
    const handle = await fs['open']!(at, flags) as Calls
    const { size } = await handle['stat']!() as { size: number }
    await handle['write']!({ position: size, data: content })
    await handle['close']!()
    return String(size)
  }
  const kinds: ReadonlyArray<readonly [string, (fs: Calls) => unknown]> = [
    [`write ${at}`, async (fs) => { await fs['writeFile']!(at, content) }],
    [`write ${at}`, async (fs) => { await fs['writeFile']!(at, content) }],
    [`read ${at}`, async (fs) => text(await fs['readFile']!(at) as Uint8Array)],
    [`stat ${at}`, async (fs) => { const { isFile } = await fs['stat']!(at) as { isFile: boolean }; return isFile }],
    [`mkdir ${at}`, async (fs) => { await fs['mkdir']!(at) }],
    [`mkdir -p ${at}/${to}`, async (fs) => { await fs['mkdir']!(`${at}/${to.slice(2)}`, { recursive: true }) }],
    [`rename ${at} ${to}`, async (fs) => { await fs['rename']!(at, to) }],
    [`rename ${at} ${to}`, async (fs) => { await fs['rename']!(at, to) }],
    [`rm ${at}`, async (fs) => { await fs['rm']!(at, { recursive: true }) }],
    [`rmdir ${at}`, async (fs) => { await fs['rmdir']!(at) }],
    [`list ${at}`, async (fs) => (await fs['readdir']!(at) as string[]).sort()],
    [`append ${at}`, written('a')], [`exclusive ${at}`, written('wx')], [`change ${at}`, written('r+')], [`truncate ${at}`, written('w+')]
  ]
  const [said, run] = kinds[next(kinds.length)] as (typeof kinds)[number]
  return { said, run }
}

async function answerOf (kind: Disk, run: () => unknown): Promise<unknown> {
  try {
    return (await run()) ?? 'done'
  } catch (error) {
    const { code, platformCode, message } = error as { code?: string, platformCode?: string, message: string }
    // Windows' own word for a path through a file, which the callers of these calls put right.
    if (kind === 'windows' && platformCode === 'ENOTDIR') return 'ENOENT'
    return platformCode ?? code ?? message
  }
}

async function treeOf (fs: Calls, folder: string): Promise<unknown> {
  const out: Record<string, unknown> = {}
  for (const name of (await fs['readdir']!(folder) as string[]).sort()) {
    const at = `${folder}/${name}`
    out[name] = (await fs['stat']!(at) as { isFile: boolean }).isFile ? new TextDecoder().decode(await fs['readFile']!(at) as Uint8Array) : await treeOf(fs, at)
  }
  return out
}

const PLACES: ReadonlyArray<[Disk, boolean, boolean]> = [['windows', true, true], ['windows', false, true], ['macos', true, true], ['macos', false, true], ['windows', true, false]]

describe.each(PLACES)('on a disk of %s, blocking %s, its root listed %s', (kind, blocking, listsRoot) => {
  const linux = foldingDisk('linux')
  const disk = foldingDisk(kind, listsRoot)
  afterAll(() => { linux.remove(); disk.remove() })

  it(`${String(RUNS)} programs say what they say on Linux`, async () => {
    const [plain] = await realms('linux', linux, blocking)
    const theirs = await realms(kind, disk, blocking)
    const first = Number(process.env['ORIVON_CASED_SEED'] ?? 1)
    for (let seed = first; seed < first + RUNS; seed++) {
      const next = numbers(seed)
      for (const fs of [plain, theirs[0]]) await fs['mkdir']!('d')
      const log: string[] = []
      for (let nth = 0; nth < STEPS; nth++) {
        const { said, run } = step(next, nth)
        const who = next(2)
        const expected = await answerOf(kind, () => run(plain))
        disk.asked = []
        const got = await answerOf(kind, () => run(theirs[who] as Calls))
        log.push(`${String(who)} ${said}: ${JSON.stringify(expected)}`)
        if (JSON.stringify(got) !== JSON.stringify(expected)) expect.fail(`seed ${String(seed)}: ${log.join('\n')}\ngot ${JSON.stringify(got)} after ${disk.asked.join(', ')}`)
      }
      const trees = [await treeOf(plain, 'd'), await treeOf(theirs[0], 'd'), await treeOf(theirs[1], 'd')]
      if (new Set(trees.map((each) => JSON.stringify(each))).size > 1) expect.fail(`seed ${String(seed)}: ${log.join('\n')}\n${JSON.stringify(trees, null, 1)}`)
      for (const fs of [plain, theirs[0]]) await fs['rm']!('d', { recursive: true })
    }
  }, 600_000)
})
