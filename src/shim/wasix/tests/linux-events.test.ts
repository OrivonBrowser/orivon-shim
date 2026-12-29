// Waiting for things (fixtures/linux-events.c): inotify, timerfd, signalfd, ppoll and SIGIO. Each expected text is what
// the same source prints on Linux, but for the changes made from outside the program, which Linux has no other half of.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const run = async (name: string): Promise<RunResult> =>
  await runProgram(fixture('linux-events'), { guestSource, args: ['linux-events.wasm', name] })

const done = (stdout: string): RunResult => ({ code: 0, signal: null, stderr: '', stdout })

describe('waiting for things', () => {
  it('tells a watched folder of what happens in it', async () => {
    expect(await run('watching')).toEqual(done('1 100 a\n1 20 a\n1 2 a\n1 8 a\n1 40 a\n1 80 b\n1 200 b\n1 8000 -\n'))
  })

  it('reads a timer and a blocked signal', async () => {
    expect(await run('timers')).toEqual(done('timer 9 1\nsignal 128 15\n'))
  })

  it('waits as Linux does: hang-ups, a signal mask, SIGIO and pipe sizes', async () => {
    expect(await run('waits')).toEqual(done('asks nothing 1 1\npending -1 1 1\nsigio 1 1\npipe 8192\n'))
  })

  it('tells a watcher of changes made outside the program', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orivon-wasix-watch-'))
    const file = join(dir, 'outside', 'new')
    let tell: (path: string, kind: 'rename' | 'change' | 'attrib') => void = () => {}
    let stopped = false
    const steps = [
      () => { writeFileSync(file, 'one'); tell('outside/new', 'rename') },
      () => { writeFileSync(file, 'two'); tell('outside/new', 'change') },
      () => { rmSync(file); tell('outside/new', 'rename') }
    ]
    let out = ''
    try {
      const result = await runProgram(fixture('linux-events'), {
        guestSource,
        args: ['linux-events.wasm', 'outside'],
        dir,
        watch: (listener) => { tell = listener; return () => { stopped = true } },
        stdout: (data) => {
          out += Buffer.from(data).toString()
          const ready = /ready (\d)\n$/.exec(out)
          if (ready !== null) setTimeout(steps[Number(ready[1])] as () => void, 30)
        }
      })
      expect(result).toMatchObject({ code: 0, stderr: '' })
      expect(out).toBe('ready 0\n1 100 new\nready 1\n1 2 new\n1 8 new\nready 2\n1 200 new\n')
      // The last watch goes with the program, and the listening with it.
      expect(stopped).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
