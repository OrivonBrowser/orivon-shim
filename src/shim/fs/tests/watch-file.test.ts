// `fs.watchFile` and `fs.unwatchFile` over a real directory (tests/support/real-disk-fs.ts), each scenario run beside Node's
// own `node:fs` on a directory of its own, so the answers written here are the ones Node gives (Node 24.11.1). A poll sees
// what is done to the directory from outside the shim, which is how these tests change a file.

import { spawnSync } from 'node:child_process'
import nodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { captureUncaught } from '../../tests/support/uncaught-capture.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')
type Stats = nodeFs.Stats | nodeFs.BigIntStats

/** What the two sides have in common: `watchFile` and `unwatchFile`, and the folder they watch. */
interface Side {
  readonly name: string
  readonly watchFile: (path: string, ...rest: unknown[]) => any
  readonly unwatchFile: (path: string, listener?: unknown) => void
  /** The folder `path` is in, for a write made outside the call under test. */
  readonly folder: string
  /** `path` as the call under test takes it. */
  readonly at: (path: string) => string
  /** Whether the watcher's handle keeps the process (Node) or the pending poll's timer keeps it (the shim). */
  readonly holds: (watcher: any) => boolean
  readonly stats: new (...args: never[]) => unknown
}

// Taken before any test replaces it, so a pause of the test is no timer of the code under test.
const realSetTimeout = globalThis.setTimeout
const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => realSetTimeout(resolve, ms)) }

let disk: RealDiskFs | undefined
const nodeFolders: string[] = []
const timers: Array<{ hasRef: () => boolean }> = []
const delays: number[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
  for (const folder of nodeFolders.splice(0)) nodeFs.rmSync(folder, { recursive: true, force: true })
  timers.length = 0
  delays.length = 0
})

/** The shim's side: its `fs` over a fresh folder. Every timer it sets is kept, so a test can ask whether the poll holds the process. */
async function shimSide (orivonOf: (made: Orivon) => Orivon = (made) => made): Promise<Side & { readonly fs: Fs, readonly disk: RealDiskFs }> {
  const made = await createRealDiskFs()
  disk = made
  ;(globalThis as GlobalWithOrivon).orivon = orivonOf(made.orivon)
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((handler: () => void, ms?: number) => {
    const timer = realSetTimeout(handler, ms)
    timers.push(timer)
    delays.push(ms ?? 0)
    return timer
  }) as typeof setTimeout)
  const fs = await import('../fs.js')
  return {
    name: 'shim',
    fs,
    disk: made,
    watchFile: (path, ...rest) => (fs.watchFile as (...args: unknown[]) => unknown)(path, ...rest),
    unwatchFile: (path, listener) => { (fs.unwatchFile as (...args: unknown[]) => void)(path, listener) },
    folder: made.root,
    at: (path) => path,
    holds: () => timers.at(-1)?.hasRef() ?? false,
    stats: fs.Stats as unknown as Side['stats']
  }
}

function nodeSide (): Side {
  const folder = nodeFs.mkdtempSync(join(tmpdir(), 'orivon-watchfile-'))
  nodeFolders.push(folder)
  return {
    name: 'node',
    watchFile: (path, ...rest) => (nodeFs.watchFile as (...args: unknown[]) => unknown)(path, ...rest),
    unwatchFile: (path, listener) => { (nodeFs.unwatchFile as (...args: unknown[]) => void)(path, listener) },
    folder,
    at: (path) => join(folder, path),
    holds: (watcher) => (watcher as { _handle: { hasRef: () => boolean } })._handle.hasRef(),
    stats: nodeFs.Stats as unknown as Side['stats']
  }
}

/** Both sides, and what `run` answers for each. */
async function both<T> (run: (side: Side) => Promise<T>): Promise<{ node: T, shim: T }> {
  const node = await run(nodeSide())
  const shim = await run(await shimSide())
  return { node, shim }
}

/** A file made whole at once: a poll running beside this thread never meets the empty file `writeFileSync` leaves for a moment. */
function put (folder: string, name: string, text: string): void {
  nodeFs.writeFileSync(join(folder, `.${name}.tmp`), text)
  nodeFs.renameSync(join(folder, `.${name}.tmp`), join(folder, name))
}

/** Until `list` holds `count` entries, and then a few polls more, so an entry too many is seen. A loaded machine takes its time over each poll. */
async function heardAll (list: readonly unknown[], count: number): Promise<void> {
  await vi.waitFor(() => { expect(list.length).toBeGreaterThanOrEqual(count) }, { timeout: 30_000, interval: 10 })
  await sleep(100)
}

/** Until the first poll is over, which is what a later change is told apart from. Node says nothing of it: it is given a while. */
async function firstPolled (side: Side): Promise<void> {
  if (side.name === 'shim') await vi.waitFor(() => { expect(timers.length).toBeGreaterThan(0) }, { timeout: 30_000, interval: 10 })
  else await sleep(500)
}

const shown = (stats: Stats): string => `${String(stats.size)}${stats.isFile() ? 'f' : ''}${stats.isDirectory() ? 'd' : ''}${Number(stats.mtimeMs) === 0 ? '0' : ''}`

describe('watchFile of a path that is created, grown and removed', () => {
  it('calls once at the start for a path that is not there, then for each change, with the old stats as the second argument', async () => {
    const answers = await both(async (side) => {
      const heard: string[] = []
      side.watchFile(side.at('a.txt'), { interval: 20, persistent: false }, (curr: Stats, prev: Stats) => { heard.push(`${shown(curr)}<-${shown(prev)}`) })
      await heardAll(heard, 1)
      put(side.folder, 'a.txt', 'hi')
      await heardAll(heard, 2)
      nodeFs.appendFileSync(join(side.folder, 'a.txt'), 'llo')
      await heardAll(heard, 3)
      nodeFs.rmSync(join(side.folder, 'a.txt'))
      await heardAll(heard, 4)
      side.unwatchFile(side.at('a.txt'))
      return heard
    })
    expect(answers.node).toEqual(['00<-00', '2f<-00', '5f<-2f', '00<-5f'])
    expect(answers.shim).toEqual(answers.node)
  })

  it('does not call at the start for a path that is there, and hears a change of size or of time alone', async () => {
    const answers = await both(async (side) => {
      put(side.folder, 'b.txt', 'abc')
      const heard: string[] = []
      side.watchFile(side.at('b.txt'), { interval: 20, persistent: false }, (curr: Stats, prev: Stats) => { heard.push(`${shown(curr)}<-${shown(prev)}`) })
      await firstPolled(side)
      heard.push('-')
      nodeFs.appendFileSync(join(side.folder, 'b.txt'), 'def')
      await heardAll(heard, 2)
      heard.push('-')
      nodeFs.utimesSync(join(side.folder, 'b.txt'), new Date(2020, 0, 1), new Date(2020, 0, 1))
      await heardAll(heard, 4)
      side.unwatchFile(side.at('b.txt'))
      return heard
    })
    expect(answers.node).toEqual(['-', '6f<-3f', '-', '6f<-6f'])
    expect(answers.shim).toEqual(answers.node)
  })

  it('hears a folder change its time when an entry is made in it', async () => {
    const answers = await both(async (side) => {
      nodeFs.mkdirSync(join(side.folder, 'dir'))
      const heard: boolean[] = []
      side.watchFile(side.at('dir'), { interval: 20, persistent: false }, (curr: Stats, prev: Stats) => { heard.push(curr.isDirectory() && prev.isDirectory() && curr.mtimeMs > prev.mtimeMs) })
      await firstPolled(side)
      // One change of the folder: a file made by `put` is two, and a look between them hears both.
      nodeFs.mkdirSync(join(side.folder, 'dir', 'x'))
      await heardAll(heard, 1)
      side.unwatchFile(side.at('dir'))
      return heard
    })
    expect(answers.node).toEqual([true])
    expect(answers.shim).toEqual(answers.node)
  })

  it('hands the listener the Stats of a missing path as Node builds them: all zero, two separate objects, an instance of fs.Stats', async () => {
    const answers = await both(async (side) => {
      const heard: unknown[] = []
      side.watchFile(side.at('missing.txt'), { interval: 20, persistent: false }, (curr: Stats, prev: Stats) => {
        heard.push({
          json: JSON.stringify(curr), same: curr === prev, instance: curr instanceof (side.stats as unknown as typeof nodeFs.Stats),
          keys: Object.keys(curr), date: curr.mtime.toISOString(), file: curr.isFile(), prevJson: JSON.stringify(prev)
        })
      })
      await heardAll(heard, 1)
      side.unwatchFile(side.at('missing.txt'))
      return heard
    })
    expect(answers.node).toHaveLength(1)
    expect(answers.node[0]).toMatchObject({ same: false, instance: true, date: '1970-01-01T00:00:00.000Z', file: false })
    expect(answers.shim).toEqual(answers.node)
  })

  it('hands BigIntStats, zeroed or not, when `bigint` is true', async () => {
    const answers = await both(async (side) => {
      const heard: string[] = []
      side.watchFile(side.at('big.txt'), { interval: 20, persistent: false, bigint: true }, (curr: nodeFs.BigIntStats, prev: nodeFs.BigIntStats) => {
        heard.push(`${curr.constructor.name} ${typeof curr.size} ${String(curr.size)} ${String(curr.atimeNs)} / ${prev.constructor.name} ${String(prev.size)}`)
      })
      await heardAll(heard, 1)
      put(side.folder, 'big.txt', 'four')
      await heardAll(heard, 2)
      side.unwatchFile(side.at('big.txt'))
      return heard.map((line) => line.replace(/ \d+ \/ /, ' N / '))
    })
    expect(answers.node).toEqual(['BigIntStats bigint 0 N / BigIntStats 0', 'BigIntStats bigint 4 N / BigIntStats 0'])
    expect(answers.shim).toEqual(answers.node)
  })
})

describe('one poller for a path', () => {
  it('shares the watcher between calls, under any spelling of the path, and keeps the first call\'s options', async () => {
    const answers = await both(async (side) => {
      put(side.folder, 'c.txt', 'c')
      const first = () => {}
      const second = () => {}
      const a = side.watchFile(side.at('c.txt'), { interval: 20, persistent: false }, first)
      const b = side.watchFile(side.at('./c.txt'), { interval: 9999 }, second)
      const names = [a === b, a.constructor.name, a.listenerCount('change')]
      const stopped: string[] = []
      a.on('stop', () => { stopped.push('stop') })
      side.unwatchFile(side.at('c.txt'), first)
      names.push(a.listenerCount('change'))
      side.unwatchFile(side.at('c.txt'), first)
      names.push(a.listenerCount('change'))
      await sleep(10)
      names.push(stopped.length)
      side.unwatchFile(side.at('c.txt'), second)
      await sleep(10)
      names.push(a.listenerCount('change'), stopped.length)
      return names
    })
    expect(answers.node).toEqual([true, 'StatWatcher', 2, 1, 1, 0, 0, 1])
    expect(answers.shim).toEqual(answers.node)
  })

  it('removes every listener when unwatchFile is given none or a value that is not a function, and ignores a path nobody watches', async () => {
    const answers = await both(async (side) => {
      const watcher = side.watchFile(side.at('d.txt'), { interval: 20, persistent: false }, () => {})
      side.watchFile(side.at('d.txt'), () => {})
      const stopped: string[] = []
      watcher.on('stop', () => { stopped.push('stop') })
      side.unwatchFile(side.at('nothing-watched.txt'))
      const before = watcher.listenerCount('change')
      side.unwatchFile(side.at('d.txt'), 5)
      await sleep(10)
      return [before, watcher.listenerCount('change'), stopped.length, watcher.ref() === watcher, watcher.unref() === watcher]
    })
    expect(answers.node).toEqual([2, 0, 1, true, true])
    expect(answers.shim).toEqual(answers.node)
  })

  it('starts a new watcher once the last listener is gone', async () => {
    const answers = await both(async (side) => {
      const first = side.watchFile(side.at('e.txt'), { interval: 20, persistent: false }, () => {})
      side.unwatchFile(side.at('e.txt'))
      const second = side.watchFile(side.at('e.txt'), { interval: 20, persistent: false }, () => {})
      side.unwatchFile(side.at('e.txt'))
      return first !== second
    })
    expect(answers.node).toBe(true)
    expect(answers.shim).toBe(true)
  })
})

describe('the arguments', () => {
  /** The error a call raises, as `name code message`, or `none`. A watcher a call made is let go. */
  function errorOf (side: Side, run: () => unknown): string {
    try {
      run()
      side.unwatchFile(side.at('a.txt'))
      return 'none'
    } catch (error) {
      const failure = error as Error & { code?: string }
      return `${failure.name} ${failure.code ?? ''} ${failure.message}`
    }
  }

  const cases: Array<[string, (side: Side) => unknown]> = [
    ['no arguments', (side) => side.watchFile(undefined as never)],
    ['no listener', (side) => side.watchFile(side.at('a.txt'))],
    ['options and no listener', (side) => side.watchFile(side.at('a.txt'), {})],
    ['a string for a listener', (side) => side.watchFile(side.at('a.txt'), 'abc')],
    ['null options', (side) => side.watchFile(side.at('a.txt'), null, () => {})],
    ['a number for a path', (side) => side.watchFile(5 as never, () => {})],
    ['a null byte in a path', (side) => side.watchFile('a\0b', () => {})],
    ['a Buffer for a path', (side) => side.watchFile(Buffer.from(side.at('a.txt')) as never, () => {})],
    ['an interval of -1', (side) => side.watchFile(side.at('a.txt'), { interval: -1 }, () => {})],
    ['an interval of 1.5', (side) => side.watchFile(side.at('a.txt'), { interval: 1.5 }, () => {})],
    ['an interval that is a string', (side) => side.watchFile(side.at('a.txt'), { interval: '10' }, () => {})],
    ['an interval of null', (side) => side.watchFile(side.at('a.txt'), { interval: null }, () => {})],
    ['an interval of undefined', (side) => side.watchFile(side.at('a.txt'), { interval: undefined }, () => {})],
    ['an interval of 2 ** 32', (side) => side.watchFile(side.at('a.txt'), { interval: 2 ** 32 }, () => {})],
    ['an interval of 0', (side) => side.watchFile(side.at('a.txt'), { interval: 0, persistent: false }, () => {})],
    ['an array for options', (side) => side.watchFile(side.at('a.txt'), [], () => {})],
    ['unwatchFile with no arguments', (side) => side.unwatchFile(undefined as never)],
    ['unwatchFile of a number', (side) => side.unwatchFile(5 as never)]
  ]

  it.each(cases)('raises what Node raises for %s', async (_name, call) => {
    const { node, shim } = await both(async (side) => errorOf(side, () => { call(side) }))
    expect(shim).toBe(node)
  })
})

describe('what the watcher keeps alive', () => {
  /** The steps the two sides share, and whether the watcher holds the process after each. */
  async function holdings (side: Side): Promise<boolean[]> {
    put(side.folder, 'h.txt', 'x')
    const path = side.at('h.txt')
    const listener = (): void => {}
    const answers: boolean[] = []
    const settled = async (): Promise<void> => { await sleep(side.name === 'shim' ? 40 : 0) }
    let watcher = side.watchFile(path, { persistent: false, interval: 1000 }, listener)
    await settled()
    answers.push(side.holds(watcher))
    watcher.ref()
    answers.push(side.holds(watcher))
    watcher.unref()
    answers.push(side.holds(watcher))
    side.watchFile(path, listener)
    answers.push(side.holds(watcher))
    watcher.ref()
    answers.push(side.holds(watcher))
    side.unwatchFile(path)
    watcher = side.watchFile(path, { interval: 1000 }, listener)
    await settled()
    answers.push(side.holds(watcher))
    watcher.unref()
    answers.push(side.holds(watcher))
    watcher.ref()
    answers.push(side.holds(watcher))
    watcher.unref()
    watcher.unref()
    answers.push(side.holds(watcher))
    watcher.ref()
    answers.push(side.holds(watcher))
    side.watchFile(path, listener)
    watcher.unref()
    answers.push(side.holds(watcher))
    watcher.unref()
    answers.push(side.holds(watcher))
    side.unwatchFile(path)
    return answers
  }

  it('counts ref and unref as Node does, a watcher shared by two calls being held by each', async () => {
    const { node, shim } = await both(holdings)
    expect(node).toEqual([false, true, false, false, false, true, false, true, false, true, true, false])
    expect(shim).toEqual(node)
  })
})

describe('the poll', () => {
  it('asks again an interval after it began, 5007 ms when none is given, and stops asking once the last listener is gone', async () => {
    const side = await shimSide()
    put(side.folder, 'p.txt', 'x')
    side.watchFile('p.txt', () => {})
    await vi.waitFor(() => { expect(delays).not.toEqual([]) }, { timeout: 30_000, interval: 5 })
    await sleep(50)
    expect(delays).toHaveLength(1)
    expect(delays[0]).toBeGreaterThan(4900)
    expect(delays[0]).toBeLessThanOrEqual(5007)
    side.unwatchFile('p.txt')
  })

  it('stats the path at once and then every interval, and no more after unwatchFile', async () => {
    let stats = 0
    const side = await shimSide((made) => {
      const stat = made.fs.stat
      made.fs.stat = async (path, ...rest) => { stats++; return await stat(path, ...rest) }
      return made
    })
    put(side.folder, 's.txt', 'x')
    const counted = async (most: number): Promise<void> => { await vi.waitFor(() => { expect(stats).toBeGreaterThanOrEqual(most) }, { timeout: 30_000, interval: 5 }) }
    // At once: an interval is a minute, which the wait for the first is not.
    side.watchFile('s.txt', { interval: 60_000, persistent: false }, () => {})
    await counted(1)
    await sleep(50)
    expect(stats).toBe(1)
    side.unwatchFile('s.txt')
    stats = 0
    const began = performance.now()
    side.watchFile('s.txt', { interval: 30, persistent: false }, () => {})
    await counted(5)
    // Four intervals, of which a timer may end each a moment early; a slow machine only takes longer.
    expect(performance.now() - began).toBeGreaterThan(4 * 25)
    side.unwatchFile('s.txt')
    await sleep(30)
    const after = stats
    await sleep(120)
    expect(stats).toBe(after)
  })

  it('tells a listener once of a failure that goes on, as it does for a path that is not there', async () => {
    const side = await shimSide()
    const heard: string[] = []
    side.watchFile('/etc/hosts', { interval: 20, persistent: false }, (curr: Stats, prev: Stats) => { heard.push(`${shown(curr)}<-${shown(prev)}`) })
    await sleep(150)
    side.unwatchFile('/etc/hosts')
    expect(heard).toEqual(['00<-00'])
  })

  it('takes a file: URL as a path', async () => {
    const side = await shimSide()
    const heard: string[] = []
    const path = new URL('file:///orivon/app/u.txt')
    side.watchFile(path as never, { interval: 20, persistent: false }, (curr: Stats) => { heard.push(shown(curr)) })
    await sleep(60)
    put(side.folder, 'u.txt', 'url')
    await sleep(120)
    side.unwatchFile('/orivon/app/u.txt')
    expect(heard).toEqual(['00', '3f'])
  })

  it('makes a listener\'s throw the process\'s uncaught exception and goes on polling', async () => {
    const side = await shimSide()
    const capture = captureUncaught()
    try {
      let calls = 0
      side.watchFile('t.txt', { interval: 20, persistent: false }, () => {
        calls++
        if (calls === 1) throw new Error('listener failed')
      })
      await sleep(60)
      put(side.folder, 't.txt', 'x')
      await sleep(120)
      await capture.settle()
      side.unwatchFile('t.txt')
      expect(calls).toBe(2)
      expect(capture.uncaught.map((error) => (error as Error).message)).toEqual(['listener failed'])
    } finally {
      capture.dispose()
    }
  })

  it('stops by `stop()` too, saying so once', async () => {
    const side = await shimSide()
    const watcher = side.watchFile('v.txt', { interval: 20, persistent: false }, () => {})
    let stopped = 0
    watcher.on('stop', () => { stopped++ })
    watcher.stop()
    watcher.stop()
    await sleep(40)
    expect(stopped).toBe(1)
    side.unwatchFile('v.txt')
  })
})

describe('watchFile and unwatchFile after process.chdir', () => {
  // Node resolves a relative path against process.cwd(), so after a chdir into `sub` the path `a.txt` is `sub/a.txt`. The shim
  // reads the directory as every other fs call does, from `process.cwd()` when it names a folder below the app's root.
  const SCRIPT = `
    const fs = require('node:fs')
    process.chdir('sub')
    const heard = []
    fs.watchFile('a.txt', { interval: 20, persistent: false }, (curr, prev) => { heard.push(curr.size + '<-' + prev.size) })
    setTimeout(() => fs.appendFileSync('a.txt', 'llo'), 100)
    setTimeout(() => { fs.unwatchFile('a.txt'); console.log(JSON.stringify(heard)) }, 300)
  `

  it('polls the file of the working directory, as Node does, and says nothing at the start for a file that is there', async () => {
    const folder = nodeFs.mkdtempSync(join(tmpdir(), 'orivon-watchfile-cwd-'))
    nodeFolders.push(folder)
    nodeFs.mkdirSync(join(folder, 'sub'))
    nodeFs.writeFileSync(join(folder, 'sub', 'a.txt'), 'hi')
    const node = spawnSync(process.execPath, ['-e', SCRIPT], { cwd: folder, encoding: 'utf8' })
    expect(JSON.parse(node.stdout)).toEqual(['5<-2'])

    const side = await shimSide()
    nodeFs.mkdirSync(join(side.folder, 'sub'))
    nodeFs.writeFileSync(join(side.folder, 'sub', 'a.txt'), 'hi')
    vi.spyOn(process, 'cwd').mockReturnValue('/orivon/app/sub')
    const heard: string[] = []
    side.watchFile('a.txt', { interval: 20, persistent: false }, (curr: Stats, prev: Stats) => { heard.push(`${String(curr.size)}<-${String(prev.size)}`) })
    await sleep(100)
    nodeFs.appendFileSync(join(side.folder, 'sub', 'a.txt'), 'llo')
    await sleep(200)
    side.unwatchFile('a.txt')
    expect(heard).toEqual(JSON.parse(node.stdout))
  })

  it('keeps one watcher per resolved path, and unwatchFile finds it from either directory', async () => {
    const side = await shimSide()
    nodeFs.mkdirSync(join(side.folder, 'sub'))
    nodeFs.writeFileSync(join(side.folder, 'sub', 'b.txt'), 'x')
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue('/orivon/app/sub')
    const relative = side.watchFile('b.txt', { interval: 20, persistent: false }, () => {})
    cwd.mockReturnValue('/orivon/app')
    const absolute = side.watchFile('sub/b.txt', { interval: 20, persistent: false }, () => {})
    expect(absolute).toBe(relative)
    cwd.mockReturnValue('/orivon/app/sub')
    side.unwatchFile('b.txt')
    // Both listeners went with it: the next call for the same path starts a watcher of its own.
    cwd.mockReturnValue('/orivon/app')
    const fresh = side.watchFile('sub/b.txt', { interval: 20, persistent: false }, () => {})
    expect(fresh).not.toBe(relative)
    side.unwatchFile('sub/b.txt')
  })
})
