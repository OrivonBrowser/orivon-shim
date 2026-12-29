// The kernel's half of dlopen on its own: who holds the lock that lets a thread add to a program's libraries, and what
// is left known after a plan that failed.

import { describe, expect, it } from 'vitest'
import { PathError } from '../../wasi/fds.js'
import { librariesCalls } from '../kernel/calls/libraries.js'
import { E } from '../kernel/errno.js'
import type { Call } from '../kernel/types.js'

/** A library of the program's folder: what it needs, by name. */
type Files = Record<string, readonly string[]>

interface Answer { errno: number, value: { root: number, libraries: Array<{ path: string }> } | string }

function processOf (files: Files): { thread: () => Call, open: (call: Call, name: string) => Promise<Answer> } {
  const info = (needed: readonly string[]): object => ({ imports: [], exports: [], functions: [], types: [], dynamic: { needed, runtimePath: [] } })
  const process = { program: { path: '/main', info: info([]) }, cwd: '/', env: [], libraries: [], threads: new Map() }
  const kernel = {
    loadProgram: async (path: string) => {
      const needed = files[path]
      if (needed === undefined) throw new PathError(E.NOENT)
      return { program: { path, info: info(needed), bytes: new Uint8Array(0) } }
    }
  }
  let answered: Answer | undefined
  let named = ''
  const thread = (): Call => ({
    kernel,
    process,
    thread: {
      ended: false,
      channel: {
        answer: (errno: number, data: Uint8Array) => {
          const text = new TextDecoder().decode(data)
          answered = { errno, value: errno === 0 ? JSON.parse(text) as Answer['value'] : text }
        }
      }
    },
    memory: { bytes: () => new TextEncoder().encode(named) }
  }) as unknown as Call
  return {
    thread,
    async open (call, name) {
      named = name
      answered = undefined
      const dlopen = librariesCalls.$dl_open as unknown as (call: Call, ...args: number[]) => Promise<number>
      await dlopen(call, 0, name.length, 0, 0, 0)
      return answered!
    }
  }
}

const lock = async (call: Call): Promise<number> => await librariesCalls.$dl_lock!(call) as number
const unlock = async (call: Call): Promise<number> => await librariesCalls.$dl_unlock!(call) as number

describe('the lock on a program\'s libraries', () => {
  it('goes to one of two threads that ask in one turn, and to the other once it is let go', async () => {
    const { thread } = processOf({})
    const [first, second] = [thread(), thread()]
    let other = false
    const one = lock(first)
    const two = lock(second).then((errno) => { other = true; return errno })
    expect(await one).toBe(0)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(other).toBe(false)
    expect(await unlock(first)).toBe(0)
    expect(await two).toBe(0)
    expect(await unlock(second)).toBe(0)
  })

  it('is taken again by the thread that holds it, and let go as many times', async () => {
    const { thread } = processOf({})
    const [first, second] = [thread(), thread()]
    await lock(first)
    await lock(first)
    expect(await unlock(first)).toBe(0)
    expect(await unlock(first)).toBe(0)
    expect(await unlock(first)).toBe(E.PERM)
    expect(await lock(second)).toBe(0)
  })
})

describe('an open that fails for one missing dependency', () => {
  const files: Files = { '/a.so': ['./b.so', './c.so'], '/b.so': [], '/d.so': ['./b.so'] }

  it('leaves the dependencies that were found to be loaded by the next open', async () => {
    const { thread, open } = processOf(files)
    const call = thread()
    expect((await open(call, './a.so')).errno).toBe(E.NOEXEC)
    const next = await open(call, './d.so')
    expect(next.errno).toBe(0)
    expect((next.value as { libraries: Array<{ path: string }> }).libraries.map((library) => library.path)).toEqual(['/b.so', '/d.so'])
  })

  it('keeps what an earlier open loaded', async () => {
    const { thread, open } = processOf(files)
    const call = thread()
    const first = await open(call, './b.so')
    expect((await open(call, './a.so')).errno).toBe(E.NOEXEC)
    expect((await open(call, './b.so')).value).toMatchObject({ root: (first.value as { root: number }).root, libraries: [] })
  })
})
