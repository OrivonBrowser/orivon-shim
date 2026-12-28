// fork, vfork, setjmp and longjmp with real programs (fixtures/fork.c). The expected output is what `wasmer run` or Linux
// gives, except where Wasmer is wrong by POSIX: a longjmp out of a signal handler, a fork in one or in a second thread,
// and the child's parent number.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { callTable } from '../kernel/calls/index.js'
import { fixture, type FixtureBuild } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

/** The calls of other parts of the kernel a case needs beside fork's. */
const has = callTable()
const needs = (...names: string[]): boolean => !names.every((name) => has.has(name))

async function run (mode: string, build: FixtureBuild = 'asyncify'): Promise<string> {
  const program = fixture('fork', build)
  const result = await runProgram(program, { guestSource, args: ['/program.wasm', mode], files: { 'program.wasm': program } })
  expect(result, result.stderr).toMatchObject({ code: 0, signal: null })
  return result.stdout
}

describe('setjmp and longjmp in the asyncify build', () => {
  it('jumps out of nested calls, with 0 read as 1', async () => {
    expect(await run('nested')).toBe('got 0 round 0\ngot 7 round 1\ngot 1 round 2\ndone\n')
  })

  it('restores one checkpoint 10,000 times without growing memory', async () => {
    // One page is the host's (memory-size.ts).
    expect(await run('loop')).toBe('rounds 10000 total 10000 pages 131\n')
  })

  it('keeps a copy of a jmp_buf good while 20,000 others come and go', async () => {
    expect(await run('many')).toBe('made 20000\nback to the copy 1\n')
  })

  it('takes a second setjmp inside the first, and in two calls of one function', async () => {
    expect(await run('twice')).toBe('seen 12\n')
  })

  it('ends a program that jumps to a jmp_buf nobody filled with 79, as Wasmer does', async () => {
    const program = fixture('fork', 'asyncify')
    const result = await runProgram(program, { guestSource, args: ['/program.wasm', 'unset'] })
    expect(result).toMatchObject({ code: 79, stdout: '' })
  })
})

describe.skipIf(needs('thread_signal'))('signal handlers that leave their stack', () => {
  // The handler's signal stays blocked after the jump, as under Linux, so it does not run a second time.
  it('jumps out of a handler', async () => {
    expect(await run('jump-signal')).toBe('got 0\nhandler 10\ngot 9\n...not reached\ndone\n')
  })

  it('sets and takes a jump inside a handler', async () => {
    expect(await run('set-signal')).toBe('handler 10 set\nhandler 10 back\n..\nafter\n')
  })

  it.skipIf(needs('proc_join'))('forks inside a handler', async () => {
    expect(await run('fork-signal')).toBe('child in handler 10\nparent waited 3\n..\nafter\n')
  })
})

describe.skipIf(needs('proc_join'))('fork', () => {
  it('gives the child its own memory and number', async () => {
    expect(await run('fork')).toBe('child mine 2 parent 1 self 1\nparent mine 1 code 5\n')
  })

  it.skipIf(needs('proc_signal'))('leaves the child with its parent\'s signal handlers', async () => {
    expect(await run('fork-handlers')).toBe('handler\nhandler\nchild heard 2\nexited 1 code 2\n')
  })

  it('forks twice in a row, and from a child', async () => {
    expect(await run('fork-twice')).toBe('1 2 1\n')
    expect(await run('grandchild')).toBe('grandchild\nchild saw 4\nparent saw 6\n')
  })

  it('forks 200 times one after another without growing memory', async () => {
    expect(await run('fork-many')).toBe('ok 200 pages 131\n')
  })

  it('keeps a setjmp taken before the fork good on both sides', async () => {
    expect(await run('fork-setjmp')).toBe('jumped in child\ncode 8\njumped in parent\n')
  })

  it('flushes each side\'s own copy of the buffers and runs atexit in both', async () => {
    expect(await run('stdio')).toBe('buffered;atexit\nbuffered;end\natexit\n')
  })

  it('forks from a thread that is not the first', async () => {
    expect(await run('thread')).toBe('child of a thread 11\nthread saw 11\njoined\n')
  })

  it.skipIf(needs('fd_pipe', 'path_open'))('shares pipes and file positions with the child', async () => {
    expect(await run('files')).toBe('read 16 through the pipe\nfile child parent\n')
  })
})

describe.each(['asyncify', 'exceptions'] as const)('vfork in the %s build', (build) => {
  describe.skipIf(needs('proc_join'))('with a child that leaves', () => {
    it('answers the child\'s code from _exit', async () => {
      expect(await run('vfork', build)).toBe('code 42\n')
    })
  })

  describe.skipIf(needs('proc_join', 'proc_exec4', 'proc_spawn2'))('with a child that runs a program', () => {
    it('execs it, and goes on after one that is not there', async () => {
      expect(await run('vfork-exec', build)).toBe('code 13\n')
      expect(await run('vfork-missing', build)).toBe('code 7\n')
    })

    it('spawns with posix_spawn', async () => {
      expect(await run('spawn', build)).toBe('said\nspawned 0 code 0\n')
    })

    it.skipIf(needs('fd_pipe'))('leaves the parent\'s descriptors as they were', async () => {
      expect(await run('vfork-fds', build)).toBe('parent still writes, child said 5 said\n')
    })
  })
})

describe('a program built without asyncify that forks', () => {
  it('ends with ENOEXEC, as Wasmer does', async () => {
    const program = fixture('fork', 'exceptions')
    const result = await runProgram(program, { guestSource, args: ['/program.wasm', 'raw-fork'] })
    expect(result).toMatchObject({ code: 45, stdout: '' })
  })
})
