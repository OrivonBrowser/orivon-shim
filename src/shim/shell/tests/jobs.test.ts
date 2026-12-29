// Background jobs, signals and endless pipelines over the app's own programs, which here are stand-ins that run until
// they are killed, as a server or a watcher does.

import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { ChildProcess } from '../../child-process/child.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { FromWorker, WorkerLike } from '../../worker/protocol.js'
import { shellWorker, type ProgramStarter } from '../run.js'

let disk: RealDiskFs
const killed: string[] = []
const running = new Set<string>()

const startProgram: ProgramStarter = (name) => {
  const child = new EventEmitter()
  const stdout = new EventEmitter()
  let timer: ReturnType<typeof setInterval> | undefined
  let closed = false
  const close = (code: number | null, signal: string | null): void => {
    if (closed) return
    closed = true
    running.delete(name)
    clearInterval(timer)
    queueMicrotask(() => { child.emit('close', code, signal) })
  }
  const say = (text: string): void => { if (!closed) stdout.emit('data', Buffer.from(text)) }
  const stdin = Object.assign(new EventEmitter(), {
    write: (data: Uint8Array) => { if (name === 'mirror') say(String(Buffer.from(data))) },
    end: () => { if (name === 'mirror') close(0, null) }
  })
  running.add(name)
  setTimeout(() => {
    if (name === 'server') { say('listening\n'); timer = setInterval(() => {}, 1000) }
    if (name === 'client') { say('got\n'); close(0, null) }
    if (name === 'watch') timer = setInterval(() => { say('x changed\n') }, 1)
  }, name === 'client' ? 20 : 0)
  return Object.assign(child, { stdin, stdout, stderr: new EventEmitter(), kill: (signal: string) => { killed.push(`${name} ${signal}`); close(null, signal); return true } }) as unknown as ChildProcess
}

interface Run { out: () => string, exit: Promise<{ code: number | null, signal: string | null }>, worker: WorkerLike }

function start (script: string): Run {
  let out = ''
  const worker = shellWorker({ script, shell: 'sh', spelled: '/bin/sh', argv0: '/bin/sh', line: 1, cwd: '/orivon/app', env: {} }, startProgram)
  const exit = new Promise<{ code: number | null, signal: string | null }>((done) => {
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (data.type === 'output') out += String(Buffer.from(data.data))
      if (data.type === 'exit') done({ code: data.code, signal: data.signal })
    }
  })
  return { out: () => out, exit, worker }
}

const stdin = (run: Run, text: string): void => { run.worker.postMessage({ type: 'stdin', data: Buffer.from(text) }) }

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: 'https://app.test' })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }))
  killed.length = 0
  running.clear()
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await disk.cleanup()
})

describe('programs beside the line', () => {
  it('runs a job beside the rest of the line and kills it by $!', async () => {
    const run = start('server & client; kill $!; wait $!; echo $?')
    expect(await run.exit).toEqual({ code: 0, signal: null })
    expect(run.out()).toBe('listening\ngot\nTerminated\n143\n')
    expect(killed).toEqual(['server SIGTERM'])
  })

  it('ends before a job that still writes into the pipe, which is then told apart, and killed by the signal of the group', async () => {
    const run = start('server & client')
    expect(await run.exit).toEqual({ code: 0, signal: null })
    expect(run.out()).toBe('listening\ngot\n')
    expect(running).toEqual(new Set(['server']))
    const after: string[] = []
    const heard = run.worker.onmessage
    run.worker.onmessage = (event) => { after.push(event.data.type); heard?.(event) }
    // Its end is told: what goes on is no part of what a terminate ends.
    run.worker.terminate()
    expect(killed).toEqual([])
    run.worker.postMessage({ type: 'signal', signal: 15, group: true })
    expect(killed).toEqual(['server SIGTERM'])
    await vi.waitFor(() => { expect(after).toEqual(['output-end', 'output-end', 'gone']) })
  })

  it('ends without a job whose output goes elsewhere, which goes on', async () => {
    const run = start('server > log 2>&1 & echo started')
    await run.exit
    run.worker.terminate()
    expect(run.out()).toBe('started\n')
    await vi.waitFor(() => { expect(running).toEqual(new Set(['server'])) })
    expect(killed).toEqual([])
  })

  it('stops a program its `timeout` gave up on', async () => {
    const run = start('timeout 0.1 server; echo $?')
    expect(await run.exit).toEqual({ code: 0, signal: null })
    expect(run.out()).toBe('124\n')
    expect(killed).toEqual(['server SIGTERM'])
    expect(running.size).toBe(0)
  })

  it('streams an endless left side and ends it by SIGPIPE', async () => {
    const run = start('watch | grep changed | head -n 2')
    expect(await run.exit).toEqual({ code: 0, signal: null })
    expect(run.out()).toBe('x changed\nx changed\n')
    expect(killed).toEqual(['watch SIGPIPE'])
  })

  it('passes input through a pipeline as it comes', async () => {
    const run = start('mirror | grep a | cat')
    stdin(run, 'a1\nb\n')
    await vi.waitFor(() => { expect(run.out()).toBe('a1\n') })
    stdin(run, 'a2\n')
    run.worker.postMessage({ type: 'stdin-end' })
    await run.exit
    expect(run.out()).toBe('a1\na2\n')
  })

  it('gives a program its input as it comes', async () => {
    const run = start('mirror')
    stdin(run, 'one\n')
    await vi.waitFor(() => { expect(run.out()).toBe('one\n') })
    run.worker.postMessage({ type: 'stdin-end' })
    expect(await run.exit).toEqual({ code: 0, signal: null })
  })

  it('kills jobs by number, which dash without job control does not', async () => {
    const run = start('server & server & kill %1 %2; wait; jobs; echo $?')
    await run.exit
    expect(killed).toEqual(['server SIGTERM', 'server SIGTERM'])
  })

  it('reports the signal a shell sent itself', async () => {
    expect(await start('kill $$').exit).toEqual({ code: null, signal: 'SIGTERM' })
  })

  it('runs the trap for the end after its jobs are told to stop', async () => {
    const run = start("server & pid=$!; trap 'kill $pid; echo stopped' EXIT; client")
    await run.exit
    expect(run.out()).toBe('listening\ngot\nstopped\n')
    expect(killed).toEqual(['server SIGTERM'])
  })
})
