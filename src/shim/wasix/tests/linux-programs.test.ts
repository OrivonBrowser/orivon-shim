// What is between programs (fixtures/linux-programs.c): signals that come around exec, a first shared mapping and a
// stop, a daemon that outlives the first program, a message queue and a terminal. The events around exec are ordered
// where the host compiles a program, which is what an exec of a new one and a first shared mapping wait for.

import esbuild from 'esbuild'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { InputQueue } from '../kernel/input.js'
import type { RunningKernel } from '../kernel/kernel.js'
import type { KernelThread } from '../kernel/process.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const program = fixture('linux-programs', 'asyncify')
/** The same program in bytes of its own (an empty custom section), so that running it compiles it anew. */
const other = new Uint8Array([...program, 0, 2, 1, 120])
/** The same program without the export that says it shares memory, as one built so that only its first shared mapping tells. */
const unmarked = Buffer.from(program)
unmarked.write('__orivon_sharex', unmarked.indexOf('__orivon_shared'))

/** Runs `what`; `compiling` is awaited before each compile after the first program's own. */
async function run (what: string, compiling: (kernel: RunningKernel) => Promise<void> = async () => {}, bytes: Uint8Array = program): Promise<RunResult> {
  let kernel: RunningKernel
  let compiled = 0
  const wasm = Object.create(WebAssembly, {
    compile: {
      value: async (bytes: Uint8Array<ArrayBuffer>) => {
        if (compiled++ > 0) await compiling(kernel)
        return await WebAssembly.compile(bytes)
      }
    }
  }) as typeof WebAssembly
  return await runProgram(bytes, {
    guestSource,
    wasm,
    args: ['/linux-programs.wasm', what, '/other.wasm'],
    files: { 'other.wasm': other },
    onStart: (started) => { kernel = started }
  })
}

/** Longer than the time a signal waits for a thread to take it. */
const LONG_LOAD_MS = 3500
const later = async (ms: number): Promise<void> => await new Promise((resolve) => setTimeout(resolve, ms))

describe('a signal around exec', () => {
  it('ends a vfork child that has not exec\'ed, and its parent goes on', async () => {
    expect((await run('killed')).stdout).toBe('exec after the signal: killed by 2\nopen after the signal: killed by 2\n')
  }, 20_000)

  it('ends a vfork child whose program is being loaded, and its parent goes on', async () => {
    const ended = async (kernel: RunningKernel): Promise<void> => {
      // The parent's helper sends the signal; the load goes on once the child has ended.
      while ([...kernel.processes.values()].every((process) => process.status === undefined)) await later(5)
    }
    expect((await run('killed-loading', ended)).stdout).toBe('signalled while loading: killed by 2\nsender: exit 0\n')
  }, 20_000)

  it('waits for a program that handles it while that program is inside a long load', async () => {
    const result = await run('trapped-loading', async () => { await later(LONG_LOAD_MS) })
    expect(result.stdout).toBe('command: exit 0\nsender: exit 0\ntrap ran for 15\n')
    expect(result.signal).toBeNull()
  }, 20_000)

  it('is not lost when it arrives during the first shared mapping', async () => {
    let compiled = 0
    const result = await run('mapping', async (kernel) => {
      compiled++
      kernel.sendSignal([...kernel.processes.values()][0]!, 15)
    }, unmarked)
    expect(compiled).toBe(1)
    expect(result.stdout).toBe('mapped 1, heard 15\n')
  }, 20_000)
})

describe('exec', () => {
  it('keeps what is ignored, in the new program, its children and what it spawns, and drops what was set back', async () => {
    const kept = 'HUP=ignored INT=ignored TERM=default'
    expect((await run('ignore')).stdout).toBe(`after exec: ${kept}\nstill here\na child's exec: ${kept}\nchild: exit 0\n` +
      `spawned: ${kept}\nspawned: exit 0\nset back before exec: HUP=default INT=ignored TERM=default\n`)
  }, 20_000)
})

describe('a daemon the first program left', () => {
  it('is told apart from the program\'s end, which is heard while it runs', async () => {
    let kernel!: RunningKernel
    let written = 0
    let left: unknown
    const dir = mkdtempSync(join(tmpdir(), 'orivon-wasix-daemon-'))
    const result = await runProgram(program, {
      guestSource,
      dir,
      args: ['/linux-programs.wasm', 'daemon'],
      stdout: (data) => { written += data.length },
      onStart: (started) => {
        kernel = started
        void started.left.then((status) => {
          left = status
          writeFileSync(join(dir, 'stop'), '')
        })
      }
    })
    expect(left).toEqual({ code: 0 })
    expect(result.code).toBe(0)
    expect(written).toBe('server started\n'.length + 256 * 4096)
    expect(kernel.processes.size).toBe(0)
    rmSync(dir, { recursive: true, force: true })
  }, 20_000)
})

describe('a stopped program', () => {
  it('has one of each standard signal waiting and every real-time one in order', async () => {
    expect((await run('stopped-queue')).stdout).toBe('real time: 1 2 3\nstandard: 1\nstopped: exit 0\n')
  }, 20_000)
})

describe('a message queue', () => {
  it('takes a registration after every message, and its close still takes the last one back', async () => {
    expect((await run('queue')).stdout).toBe('failed 0\nlocked 0\nclosed 0\nregistered again 0\nclosed 0 0 0\n')
  }, 60_000)
})

/** True while a child of the first program waits inside a read. */
const childReads = (kernel: RunningKernel): boolean => [...kernel.processes.values()].slice(1).some((process) =>
  [...process.threads.values()].some((thread) => (thread as KernelThread).channel.read()?.name === 'fd_read' && (thread as KernelThread).waiting))

/**
 * Runs `what` in a terminal, typing each string once the screen shows what comes before it, and once `ready` says so
 * where the step has one.
 */
async function typed (what: string, steps: ReadonlyArray<readonly [string, string, ((kernel: RunningKernel) => boolean)?]>): Promise<string> {
  let kernel!: RunningKernel
  const stdin = new InputQueue()
  let screen = ''
  let seen = 0
  let next = 0
  const type = (): void => {
    for (let step = steps[next]; step !== undefined; step = steps[next]) {
      const [shown, keys, ready] = step
      const at = screen.indexOf(shown, seen)
      if (at < 0) return
      if (ready !== undefined && !ready(kernel)) { setTimeout(type, 5); return }
      seen = at + shown.length
      next++
      stdin.push(new TextEncoder().encode(keys))
    }
  }
  await runProgram(program, {
    guestSource,
    args: ['/linux-programs.wasm', what],
    terminal: { columns: 80, rows: 24 },
    stdin,
    onStart: (started) => { kernel = started },
    stdout: (data) => {
      screen += new TextDecoder().decode(data)
      type()
    }
  })
  return screen
}

describe('a terminal', () => {
  it('loses none of a paste longer than it holds', async () => {
    expect(await typed('paste', [['paste now', 'p'.repeat(200_000)]])).toContain('got 200000, of them 200000')
  }, 60_000)

  it('gives an end of file typed ahead as a NUL byte once lines are off', async () => {
    const screen = await typed('end-ahead', [['type the end', '\x04'], ['raw now', 'k']])
    expect(screen).toContain('read 1 byte 0\r\nread 1 byte k')
  }, 20_000)

  it('gives what is typed after a raw reader has stopped to the program in front', async () => {
    const screen = await typed('stop-reading', [['child reads', '\x1a', childReads], ['child stopped', 's'], ['child goes on', 'c']])
    expect(screen).toContain('shell got s')
    expect(screen).toContain('child got c')
  }, 20_000)
})
