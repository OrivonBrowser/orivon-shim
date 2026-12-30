// child_process end to end in Node: the real module, the real Worker runtime
// run in-process (support/in-process-worker.ts), programs served by a fetch
// stub, and a real directory standing in for the broker.

import { EventEmitter } from 'node:events'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { OrivonShimError } from '../../errors.js'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type ShimProcess } from '../../globals.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { echoProgram, failingProgram } from '../../wasi/tests/support/programs.js'
import { tourFixture } from '../../wasi-p2/tests/support/component-fixture.js'
import type { WorkerLike } from '../../worker/protocol.js'
import { ChildProcess as ChildOfWorker, type ChildOptions } from '../child.js'
import childProcess, { type ChildProcess, exec, execFile, execFileSync, fork, spawn } from '../index.js'
import type { SpawnOptions } from '../spawn.js'
import { type SpawnFn, runSpawnSync } from '../spawn-sync.js'
import fs from '../../fs/fs.js'
import { failNext, forkModules, workers } from './support/in-process-worker.js'
import { asOrdinaryUser } from './support/ordinary-user.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://app.test'
const COMPONENT_HEADER = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x0d, 0x00, 0x01, 0x00])
const tour = tourFixture()
/** The fixture component's jco output under `<dir>.p2/`, as a port ships it. */
function componentOutput (dir: string, glue: string = tour.glue): Record<string, Uint8Array<ArrayBuffer> | string> {
  return { [`${dir}.p2/${dir.slice(dir.lastIndexOf('/') + 1)}.js`]: glue, ...Object.fromEntries([...tour.cores].map(([name, bytes]) => [`${dir}.p2/${name}`, bytes as Uint8Array<ArrayBuffer>])) }
}
const PROGRAMS: Record<string, Uint8Array<ArrayBuffer> | string> = {
  '/bin/tour.wasm': COMPONENT_HEADER,
  ...componentOutput('/bin/tour'),
  ...componentOutput('/bin/only'),
  '/bin/raw.wasm': COMPONENT_HEADER,
  '/bin/unmarked.wasm': COMPONENT_HEADER,
  ...componentOutput('/bin/unmarked', tour.glue.replace(/([\w$]+)\.manuallyAsync\s*=\s*!0/g, 'void 0')),
  '/bin/fallback.p2/fallback.js': '<!doctype html><title>index</title>',
  '/bin/echo.wasm': echoProgram(),
  '/bin/fail.wasm': failingProgram('went wrong\n', 3),
  '/bin/native': new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0])
}

let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  vi.stubGlobal('fetch', async (url: string) => {
    const bytes = PROGRAMS[new URL(url).pathname]
    return bytes === undefined ? new Response(null, { status: 404 }) : new Response(bytes)
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  forkModules.clear()
  await disk.cleanup()
})

function events (child: ChildProcess): Promise<string[]> {
  const seen: string[] = []
  child.on('spawn', () => seen.push('spawn'))
  child.on('exit', (code, signal) => seen.push(`exit ${String(code)} ${String(signal)}`))
  child.on('error', (error: { code?: string }) => seen.push(`error ${error.code ?? ''}`))
  return new Promise((resolve) => child.on('close', (code, signal) => { seen.push(`close ${String(code)} ${String(signal)}`); resolve(seen) }))
}

describe.skipIf(!hasJspi)('spawn', () => {
  it('runs a WASI program: stdin in, stdout out, then exit and close in Node\'s order', async () => {
    const child = spawn('/bin/echo', ['arg'])
    const chunks: string[] = []
    child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk.toString()))
    const order = events(child)
    child.stdin?.write('hello ')
    child.stdin?.end('child')
    expect(await order).toEqual(['spawn', 'exit 0 null', 'close 0 null'])
    expect(chunks.join('')).toBe('hello child')
    expect(child.exitCode).toBe(0)
    expect(child.pid).toBeGreaterThan(1)
    expect(child.spawnargs).toEqual(['/bin/echo', 'arg'])
  })

  it('emits error then close for a missing program, with Node\'s ENOENT shape', async () => {
    const child = spawn('git', ['--version'])
    const errors: Array<{ code: string, syscall: string }> = []
    child.on('error', (error: { code: string, syscall: string }) => errors.push(error))
    await new Promise((resolve) => child.on('close', resolve))
    expect(errors[0]).toMatchObject({ code: 'ENOENT', syscall: 'spawn git' })
  })

  it('refuses a native program by name, with ENOEXEC', async () => {
    const child = spawn('/bin/native')
    const order = events(child)
    expect(await order).toEqual(['error ENOEXEC', 'close -8 null'])
  })

  it('kills a running program: its Worker is terminated and it reports the signal', async () => {
    const child = spawn('/bin/echo')
    const order = events(child)
    await new Promise((resolve) => child.once('spawn', resolve))
    expect(child.kill()).toBe(true)
    child.stdout?.resume()
    expect(await order).toEqual(['spawn', 'exit null SIGTERM', 'close null SIGTERM'])
    expect(child.killed).toBe(true)
    expect(workers.at(-1)?.terminated).toBe(true)
    expect(child.kill()).toBe(false)
  })

  // execa waits for 'spawn' and 'exit' both: a time limit shorter than the start of the child left it waiting forever.
  it('tells of the spawn before the exit of a child killed before it ran anything, as Node does', async () => {
    const child = spawn('/bin/echo')
    const order = events(child)
    expect(child.kill()).toBe(true)
    child.stdout?.resume()
    expect(await order).toEqual(['spawn', 'exit null SIGTERM', 'close null SIGTERM'])
  })

  it('answers kill(0) with whether the child runs, and emits exit only after kill() returns, as Node does', async () => {
    const child = spawn('/bin/echo')
    await new Promise((resolve) => child.once('spawn', resolve))
    expect(child.kill(0)).toBe(true)
    child.kill()
    const exit = new Promise((resolve) => child.once('exit', (_code, signal) => resolve(signal)))
    expect(await exit).toBe('SIGTERM')
    expect(child.kill(0)).toBe(false)
  })

  describe('reached through process.kill by its pid', () => {
    function pagesProcess (): ShimProcess {
      const target: GlobalsTarget = {}
      installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
      return target.process as ShimProcess
    }
    const absent = expect.objectContaining({ code: 'ESRCH', errno: -3, syscall: 'kill', message: 'kill ESRCH' }) as unknown

    it('answers signal 0 while the child runs, ends it with any other signal, and ESRCH once it has ended', async () => {
      const page = pagesProcess()
      const child = spawn('/bin/echo')
      const order = events(child)
      await new Promise((resolve) => child.once('spawn', resolve))
      const pid = child.pid as number
      // A child takes a number after that of the realm that starts it, which is not `page` here.
      expect(pid).toBeGreaterThan(process.pid)
      expect(page.kill(pid, 0)).toBe(true)
      expect(page._kill(pid, 0)).toBe(0)
      expect(page.kill(pid, 'SIGKILL')).toBe(true)
      child.stdout?.resume()
      expect(await order).toEqual(['spawn', 'exit null SIGKILL', 'close null SIGKILL'])
      expect(() => page.kill(pid, 0)).toThrow(absent)
      expect(() => page.kill(pid)).toThrow(absent)
      expect(page._kill(pid, 15)).toBe(-3)
    })

    it('gives the signal as a number or by name, SIGTERM for none, and refuses an unknown name and a signal out of range', async () => {
      const page = pagesProcess()
      const first = spawn('/bin/echo')
      const second = spawn('/bin/echo')
      const orders = [events(first), events(second)]
      await Promise.all([first, second].map(async (child) => await new Promise((resolve) => child.once('spawn', resolve))))
      expect(first.pid).not.toBe(second.pid)
      expect(page.kill(first.pid as number)).toBe(true)
      expect(page.kill(second.pid as number, 2)).toBe(true)
      first.stdout?.resume()
      second.stdout?.resume()
      expect(await orders[0]).toEqual(['spawn', 'exit null SIGTERM', 'close null SIGTERM'])
      expect(await orders[1]).toEqual(['spawn', 'exit null SIGINT', 'close null SIGINT'])
      const third = spawn('/bin/echo')
      const last = events(third)
      await new Promise((resolve) => third.once('spawn', resolve))
      expect(() => page.kill(third.pid as number, 'SIGFOO')).toThrow(expect.objectContaining({ code: 'ERR_UNKNOWN_SIGNAL', message: 'Unknown signal: SIGFOO' }))
      expect(() => page.kill(third.pid as number, 999)).toThrow(expect.objectContaining({ code: 'EINVAL', errno: -22, message: 'kill EINVAL' }))
      expect(page.kill(third.pid as number, 0)).toBe(true)
      third.kill()
      third.stdout?.resume()
      await last
    })
  })

  it('reports a Worker that cannot be created as a spawn failure: error, then close', async () => {
    failNext.worker = true
    const child = spawn('/bin/echo')
    const order = events(child)
    expect(await order).toEqual(['error ENOEXEC', 'close -8 null'])
  })

  it('refuses an IPC channel and a descriptor past stderr by name, as a child that fails: error, then close', async () => {
    // Node runs each of these, so it would throw none of them at the call: the refusal reaches the 'error' event.
    for (const options of [{ stdio: ['pipe', 'pipe', 'pipe', 'ipc'] }, { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] }] as unknown as SpawnOptions[]) {
      const child = spawn('/bin/echo', [], options)
      const refusal = new Promise<unknown>((resolve) => child.once('error', resolve))
      expect(await events(child)).toEqual(['error ', 'close -1 null'])
      expect(await refusal).toBeInstanceOf(OrivonShimError)
    }
  })

  it('refuses another user as it is called, with the EPERM Node throws there, and takes its own', () => {
    // Root is uid 0 itself, so the tests answer as an ordinary user whoever runs them.
    asOrdinaryUser()
    expect(() => spawn('/bin/echo', [], { uid: 0 })).toThrow(expect.objectContaining({ code: 'EPERM', errno: -1, syscall: 'spawn', message: 'spawn EPERM' }))
    expect(() => spawn('/bin/echo', [], { uid: 'a' as unknown as number })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    spawn('/bin/echo', [], { uid: process.getuid?.() as number, gid: process.getgid?.() as number }).kill()
  })
})

describe.skipIf(!hasJspi)('runSpawnSync -- spawnSync/execSync/execFileSync\'s server-side half', () => {
  it('runs the echo WASI program with input, and collects it back on stdout', async () => {
    const result = await runSpawnSync(spawn, {
      command: '/bin/echo', args: [], env: {}, maxBuffer: 1024 * 1024, input: new TextEncoder().encode('blocking input')
    })
    expect(result.status).toBe(0)
    expect(result.signal).toBeNull()
    expect(result.error).toBeUndefined()
    expect(new TextDecoder().decode(result.stdout ?? new Uint8Array(0))).toBe('blocking input')
    expect(result.pid).toBeGreaterThan(1)
  })

  it('reports a non-zero exit as status, with stderr collected and no error', async () => {
    const result = await runSpawnSync(spawn, { command: '/bin/fail', args: [], env: {}, maxBuffer: 1024 * 1024 })
    expect(result.status).toBe(3)
    expect(result.signal).toBeNull()
    expect(result.error).toBeUndefined()
    expect(new TextDecoder().decode(result.stderr ?? new Uint8Array(0))).toBe('went wrong\n')
  })

  // A real WASI program cannot outrun a real timeout deterministically in this
  // in-process fixture (its fd_read bridge resolves entirely through
  // microtasks, which starve a real setTimeout forever rather than race it),
  // so this proves the one thing runSpawnSync itself adds with a fake
  // spawn() standing in for a real child -- runSpawnSync arms its OWN timer
  // (never spawn()'s own applyLifetime, which cannot tell a timeout kill from
  // any other) and reports the kill it causes as ETIMEDOUT, matching Node's
  // own message/errno/syscall (measured).
  it('kills with killSignal on its own timeout, reporting ETIMEDOUT -- not spawn()\'s own timeout option', async () => {
    const seenOptions: SpawnOptions[] = []
    class FakeChild extends EventEmitter {
      pid = 99
      stdin = { end: () => {}, on: () => {} }
      stdout = Object.assign(new EventEmitter(), { destroy: () => {} })
      stderr = Object.assign(new EventEmitter(), { destroy: () => {} })
      kill (signal?: string | number): boolean {
        queueMicrotask(() => { this.emit('close', null, signal ?? 'SIGTERM') })
        return true
      }
    }
    const fakeChild = new FakeChild()
    const fakeSpawn: SpawnFn = (_command, _args, options) => {
      seenOptions.push(options)
      return fakeChild as unknown as ChildProcess
    }
    const result = await runSpawnSync(fakeSpawn, { command: '/bin/x', args: [], env: {}, maxBuffer: 1024, timeout: 5, killSignal: 'SIGKILL' })
    // runSpawnSync's own timer causes the kill, not spawn()'s -- so `timeout`
    // itself must NOT reach spawn()'s options this time (finding 6).
    expect(seenOptions[0]?.timeout).toBeUndefined()
    expect(seenOptions[0]).toMatchObject({ killSignal: 'SIGKILL' })
    expect(result.status).toBeNull()
    expect(result.signal).toBe('SIGKILL')
    expect(result.error).toMatchObject({
      code: 'ETIMEDOUT', errno: -110, syscall: 'spawnSync /bin/x', message: 'spawnSync /bin/x ETIMEDOUT'
    })
  })

  it('kills a program whose output crosses maxBuffer, reporting ENOBUFS', async () => {
    const result = await runSpawnSync(spawn, {
      command: '/bin/echo', args: [], env: {}, maxBuffer: 4, input: new TextEncoder().encode('more than four bytes')
    })
    // Node's too is the status of a program that had ended by itself when the kill came.
    expect([null, 0]).toContain(result.status)
    expect(result.error).toMatchObject({ code: 'ENOBUFS' })
  })

  class FakeChild extends EventEmitter {
    pid = 1
    stdin = { end: () => {}, on: () => {} }
    stdout = Object.assign(new EventEmitter(), { destroy: () => {} })
    stderr = Object.assign(new EventEmitter(), { destroy: () => {} })
    kill (): boolean { queueMicrotask(() => this.emit('close', null, 'SIGTERM')); return true }
  }

  // Node counts stdout and stderr TOGETHER against one maxBuffer, and keeps
  // the chunk that crosses it -- measured against Node's own spawnSync
  // (finding 12): 2+2 bytes against a limit of 4, then one more chunk, still
  // reports ENOBUFS with every byte kept, not the earlier per-stream count
  // that silently dropped the crossing chunk.
  it('counts stdout and stderr TOGETHER against maxBuffer, keeping the chunk that crosses it', async () => {
    const fakeChild = new FakeChild()
    const fakeSpawn: SpawnFn = () => fakeChild as unknown as ChildProcess
    const resultPromise = runSpawnSync(fakeSpawn, { command: '/bin/x', args: [], env: {}, maxBuffer: 4 })
    fakeChild.stdout.emit('data', Buffer.from('ab'))
    fakeChild.stderr.emit('data', Buffer.from('cd'))
    fakeChild.stdout.emit('data', Buffer.from('e'))
    const result = await resultPromise
    expect(result.error).toMatchObject({ code: 'ENOBUFS' })
    expect(new TextDecoder().decode(result.stdout ?? new Uint8Array(0))).toBe('abe')
    expect(new TextDecoder().decode(result.stderr ?? new Uint8Array(0))).toBe('cd')
  })

  // execSync/execFileSync's own default (unlike spawnSync's): the child's
  // stderr also reaches the parent's stderr as it streams, not only the
  // captured result (finding 12).
  it('forwardStderr also prints each stderr line while still capturing it -- execSync/execFileSync\'s own default, never spawnSync\'s', async () => {
    const fakeChild = new FakeChild()
    const fakeSpawn: SpawnFn = () => fakeChild as unknown as ChildProcess
    const printed: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((line: string) => { printed.push(line) })
    const resultPromise = runSpawnSync(fakeSpawn, { command: '/bin/x', args: [], env: {}, maxBuffer: 1024, forwardStderr: true })
    fakeChild.stderr.emit('data', Buffer.from('first\nsecond\n'))
    fakeChild.emit('close', 0, null)
    const result = await resultPromise
    spy.mockRestore()
    expect(printed).toEqual(['first', 'second'])
    expect(new TextDecoder().decode(result.stderr ?? new Uint8Array(0))).toBe('first\nsecond\n')
  })

  // A non-'pipe' stdio has no stream to collect from (child.ts's own
  // stdout/stderr getters are null there) -- the wire result reports `null`,
  // not empty bytes, matching Node's own null output for 'ignore'/'inherit',
  // and the real requested mode reaches spawn() instead of always 'pipe'.
  it('a non-\'pipe\' stdio reaches spawn(), and reports null stdout/stderr, not empty bytes', async () => {
    class FakeIgnoredChild extends EventEmitter {
      pid = 1
      stdin = null
      stdout = null
      stderr = null
      kill (): boolean { return false }
    }
    const fakeChild = new FakeIgnoredChild()
    const seenOptions: SpawnOptions[] = []
    const fakeSpawn: SpawnFn = (_command, _args, options) => { seenOptions.push(options); return fakeChild as unknown as ChildProcess }
    const resultPromise = runSpawnSync(fakeSpawn, { command: '/bin/x', args: [], env: {}, maxBuffer: 1024, stdio: 'ignore' })
    fakeChild.emit('close', 0, null)
    const result = await resultPromise
    expect(seenOptions[0]).toMatchObject({ stdio: 'ignore' })
    expect(result.status).toBe(0)
    expect(result.stdout).toBeNull()
    expect(result.stderr).toBeNull()
  })

  it('reports a spawn failure (a missing program) as .error, with no pid', async () => {
    const result = await runSpawnSync(spawn, { command: 'git', args: ['--version'], env: {}, maxBuffer: 1024 * 1024 })
    expect(result.status).toBeNull()
    expect(result.error).toMatchObject({ code: 'ENOENT' })
  })
})

describe.skipIf(!hasJspi)('spawn a WASI 0.2 component', () => {
  it('runs its jco output: stdin in, stdout and stderr out, a file through orivon.fs, and its exit', async () => {
    const child = spawn('/bin/tour')
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk: Uint8Array) => { stdout += new TextDecoder().decode(chunk) })
    child.stderr?.on('data', (chunk: Uint8Array) => { stderr += new TextDecoder().decode(chunk) })
    const seen = events(child)
    child.stdin?.end('from spawn\n')
    expect(await seen).toEqual(['spawn', 'exit 1 null', 'close 1 null'])
    expect(stdout).toBe('from spawn\n')
    expect(stderr).toBe('done\n')
    expect(await disk.readRealFile('from-component.txt')).toBe('written by a component\n')
  })

  it('finds the output alone, with no .wasm beside it', async () => {
    const child = spawn('/bin/only')
    child.stdin?.end()
    expect(await events(child)).toContain('exit 1 null')
  })

  it('keeps a missing program ENOENT where the server answers every path with a fallback page', async () => {
    expect(await events(spawn('/bin/fallback'))).toEqual(['error ENOENT', 'close -2 null'])
  })

  it('refuses a component shipped without its jco output, naming the command to make it', async () => {
    const failure = new Promise<{ code?: string, message: string }>((resolve) => spawn('/bin/raw').on('error', resolve))
    expect(await failure).toMatchObject({ code: 'ENOEXEC', message: expect.stringMatching(/jco transpile \/bin\/raw\.wasm --name raw -o raw\.p2/) })
  })

  it('refuses output that lowers the host\'s asynchronous imports synchronously, naming them', async () => {
    const failure = new Promise<{ code?: string, message: string }>((resolve) => spawn('/bin/unmarked').on('error', resolve))
    expect(await failure).toMatchObject({ code: 'ENOEXEC', message: expect.stringContaining('wasi:io/streams#blockingWriteAndFlush') })
  })
})

describe.skipIf(!hasJspi)('execFile and exec', () => {
  it('buffers output for the callback, and gives a failed command Node\'s error shape', async () => {
    const result = await new Promise<{ error: unknown, stdout: unknown, stderr: unknown }>((resolve) => {
      execFile('/bin/fail', (error, stdout, stderr) => resolve({ error, stdout, stderr }))
    })
    expect(result.stderr).toBe('went wrong\n')
    expect(result.error).toMatchObject({ code: 3, killed: false, signal: null, cmd: '/bin/fail' })
  })

  it('resolves through util.promisify with stdout and stderr, as Node\'s execFile does', async () => {
    const run = promisify(execFile) as unknown as (file: string, args: string[]) => Promise<{ stdout: string, stderr: string }> & { child: ChildProcess }
    const pending = run('/bin/echo', [])
    pending.child.stdin?.end('piped')
    expect(await pending).toEqual({ stdout: 'piped', stderr: '' })
  })

  it('rejects through util.promisify for a missing program, so an "is it installed" check takes its branch', async () => {
    const run = promisify(execFile) as unknown as (file: string, args: string[]) => Promise<unknown>
    await expect(run('git', ['--version'])).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('names the command in the error of one that cannot run, as Node does', async () => {
    const error = await new Promise<unknown>((resolve) => { execFile('git', ['--version'], (failure) => resolve(failure)) })
    expect(error).toMatchObject({ code: 'ENOENT', cmd: 'git --version' })
  })

  it('reads the options that follow an undefined args, as Node\'s execFile does', async () => {
    const error = await new Promise<unknown>((resolve) => {
      const child = execFile('/bin/echo', undefined, { maxBuffer: 2 }, (failure) => resolve(failure))
      child.stdin?.end('over two bytes')
    })
    expect(error).toMatchObject({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
  })

  it('counts maxBuffer in bytes, also of text', async () => {
    const error = await new Promise<unknown>((resolve) => {
      const child = execFile('/bin/echo', [], { maxBuffer: 10 }, (failure) => resolve(failure))
      child.stdin?.end('\u00e9'.repeat(8))
    })
    expect(error).toMatchObject({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
  })

  it('stops a child whose output passes maxBuffer', async () => {
    const error = await new Promise<unknown>((resolve) => {
      const child = execFile('/bin/echo', [], { maxBuffer: 4 }, (failure) => resolve(failure))
      child.stdin?.end('more than four bytes')
    })
    expect(error).toMatchObject({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
  })

  it('gives the program\'s own listeners on exec\'s streams text in the call\'s encoding, and Buffers without one, as Node does', async () => {
    for (const [encoding, expected] of [[undefined, 'string'], ['buffer', 'object']] as const) {
      const heard: unknown[] = []
      const stdout = await new Promise<unknown>((resolve) => {
        const child = execFile('/bin/echo', [], encoding === undefined ? {} : { encoding }, (_error, out) => resolve(out))
        child.stdout?.on('data', (chunk) => heard.push(chunk))
        child.stdin?.end('caf\u00e9')
      })
      expect(heard.map((chunk) => typeof chunk)).toContain(expected)
      expect(String(expected === 'string' ? heard.join('') : Buffer.concat(heard as Buffer[]))).toBe('caf\u00e9')
      expect(String(stdout)).toBe('caf\u00e9')
    }
  })

  it('writes to and reads from a descriptor the parent closes right after spawn, as Node\'s duplicate of it allows', async () => {
    await disk.orivon.fs.writeFile('given.txt', new TextEncoder().encode('kept input'))
    const open = async (path: string, flags: string): Promise<number> => await new Promise((resolve, reject) => { fs.open(path, flags, (error, fd) => { if (error === null) resolve(fd as number); else reject(error) }) })
    const input = await open('given.txt', 'r')
    const log = await open('log.txt', 'a')
    const child = spawn('/bin/echo', [], { stdio: [input, log, log] })
    fs.closeSync(input)
    fs.closeSync(log)
    expect((await events(child)).at(-1)).toBe('close 0 null')
    expect(await disk.readRealFile('log.txt')).toBe('kept input')
  })

  it('starts no shell for a `shell` of null, so an argument is never read as a command line, as in Node', async () => {
    const child = spawn('echo', ['a; echo b'], { shell: null as unknown as boolean })
    expect(child.spawnargs).toEqual(['echo', 'a; echo b'])
    let out = ''
    child.stdout?.on('data', (chunk) => { out += String(chunk) })
    await events(child)
    expect(out).toBe('a; echo b\n')
  })

  it('keeps a closed log open for the daemon a program leaves running, until that is gone too', async () => {
    const log = await new Promise<number>((resolve, reject) => { fs.open('daemon.txt', 'a', (error, fd) => { if (error === null) resolve(fd as number); else reject(error) }) })
    const child = new ChildOfWorker({ spawnfile: 'd', spawnargs: ['d'], stdio: ['ignore', 'ignore', 'ignore'], redirects: [undefined, { kind: 'fd', fd: log }, undefined], ipc: false, serialization: 'json' })
    fs.closeSync(log)
    const worker: WorkerLike = { onmessage: null, onerror: null, postMessage: () => {}, terminate: () => {} }
    child.attach(worker, { dispose: async () => {} })
    const tell = (data: unknown): void => { worker.onmessage?.({ data } as MessageEvent) }
    const say = (text: string): void => { tell({ type: 'output', stream: 'stdout', data: new TextEncoder().encode(text) }) }
    const over = new Promise((resolve) => { child.once('exit', resolve) })
    tell({ type: 'started', takesSignals: true })
    say('program ')
    tell({ type: 'exit', code: 0, signal: null, orphans: true })
    await over
    say('daemon')
    tell({ type: 'gone' })
    await vi.waitFor(async () => { expect(await disk.readRealFile('daemon.txt')).toBe('program daemon') })
  })

  it('splits exec\'s command into a program and arguments', async () => {
    const stderr = await new Promise<unknown>((resolve) => { exec('/bin/fail "an argument"', (_error, _stdout, err) => resolve(err)) })
    expect(stderr).toBe('went wrong\n')
  })

  it('runs a command line that needs a shell, the app\'s own programs in it, and reports the shell\'s status', async () => {
    const command = 'echo one | /bin/echo; /bin/fail; echo $?'
    let child: ChildProcess | undefined
    const answered = new Promise<[unknown, unknown, unknown]>((resolve) => {
      child = exec(command, (error, stdout, stderr) => { resolve([error, stdout, stderr]) })
    })
    expect(await answered).toEqual([null, 'one\n3\n', 'went wrong\n'])
    expect(child).toMatchObject({ spawnfile: '/bin/sh', spawnargs: ['/bin/sh', '-c', command] })
  })

  it('gives exec\'s promise form and execFile with a shell the same shell', async () => {
    await expect(promisify(exec)('echo $((6*7))')).resolves.toEqual({ stdout: '42\n', stderr: '' })
    const output = await new Promise<unknown>((resolve) => { execFile('echo', ['a', '|', 'tr', 'a', 'b'], { shell: true }, (_failure, stdout) => resolve(stdout)) })
    expect(output).toBe('b\n')
  })

  it('throws Node\'s own argument errors at the call, as Node does', () => {
    expect(() => exec('')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE', message: "The argument 'file' cannot be empty. Received ''" }))
    expect(() => exec(42 as unknown as string)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
  })

  it('refuses the synchronous forms by name outside a Worker with the synchronous channel', () => {
    expect(() => execFileSync('/bin/echo')).toThrow(OrivonShimError)
    expect(() => execFileSync('/bin/echo')).toThrow(/forked child or a worker_threads.Worker/)
    expect(() => (childProcess as unknown as { spawnSync: (cmd: string) => void }).spawnSync('/bin/echo')).toThrow(OrivonShimError)
  })
})

describe('fork', () => {
  it('runs an app module with IPC both ways, argv and the page\'s orivon', async () => {
    forkModules.set(`${ORIGIN}/child.js`, (scope) => {
      const proc = scope.process as unknown as { argv: string[], on: (event: string, listener: (message: unknown) => void) => void, send: (message: unknown) => void }
      proc.on('message', async (message) => {
        const orivon = scope.orivon as Orivon
        await orivon.fs.writeFile('from-child.txt', new TextEncoder().encode(String((message as { text: string }).text)))
        proc.send({ done: true, argv: proc.argv })
      })
    })
    const child = fork('/child.js', ['one'])
    const reply = new Promise((resolve) => child.once('message', resolve))
    child.send({ text: 'written by the child' })
    expect(await reply).toEqual({ done: true, argv: [process.execPath, '/child.js', 'one'] })
    expect(await disk.readRealFile('from-child.txt')).toBe('written by the child')
    expect(child.connected).toBe(true)
    child.kill()
  })

  it('reports the module\'s process.exit code', async () => {
    forkModules.set(`${ORIGIN}/exits.js`, (scope) => { (scope.process as unknown as { exit: (code: number) => never }).exit(2) })
    const child = fork('/exits.js', [], { silent: true })
    const code = await new Promise((resolve) => child.once('exit', resolve))
    expect(code).toBe(2)
  })

  it('refuses a native execPath by name, and demands an IPC channel as Node does', () => {
    expect(() => fork('/child.js', [], { execPath: '/opt/helper' })).toThrow(OrivonShimError)
    expect(() => fork('/child.js', [], { stdio: ['pipe', 'pipe', 'pipe'] })).toThrow(expect.objectContaining({ code: 'ERR_CHILD_PROCESS_IPC_REQUIRED' }))
    // One word stands for the streams and the channel, as in Node.
    const worded = fork('/child.js', [], { stdio: 'pipe' })
    expect(worded.connected).toBe(true)
    expect(worded.stdout).not.toBeNull()
    worded.kill()
  })

  it('warns once that execArgv is dropped, rather than silently ignoring it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const first = fork('/child.js', [], { execArgv: ['--first-flag'] })
    const second = fork('/child.js', [], { execArgv: ['--second-flag'] })
    expect(warn.mock.calls.filter((call) => String(call[0]).includes('execArgv'))).toHaveLength(1)
    first.kill()
    second.kill()
  })
})

describe.skipIf(!hasJspi)('a child of a signal that outlives it', () => {
  it('lets go of the signal once it has closed', async () => {
    const controller = new AbortController()
    const removed = vi.spyOn(controller.signal, 'removeEventListener')
    const child = spawn('/bin/echo', [], { signal: controller.signal })
    child.stdin?.end()
    child.stdout?.resume()
    await new Promise((resolve) => child.on('close', resolve))
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function))
  })
})

describe('a child started where there is no orivon', () => {
  it('leaves no Worker behind', async () => {
    vi.stubGlobal('orivon', undefined)
    const before = workers.length
    const child = fork('/child.js')
    const failure = await new Promise((resolve) => child.once('error', resolve))
    expect(failure).toMatchObject({ code: 'ENOEXEC' })
    expect(workers.slice(before).filter((worker) => !worker.terminated)).toEqual([])
  })
})

describe('a report of the signals a child handles', () => {
  /** A running child, with what it was posted and whether its Worker was ended. */
  function running (takesSignals: boolean): { child: ChildOfWorker, worker: WorkerLike, posted: unknown[], ended: () => boolean } {
    const posted: unknown[] = []
    let ended = false
    const child = new ChildOfWorker({ spawnfile: 'node', spawnargs: ['node'], stdio: ['ignore', 'ignore', 'ignore'], ipc: true, serialization: 'json' })
    const worker: WorkerLike = { onmessage: null, onerror: null, postMessage: (message) => { posted.push(message) }, terminate: () => { ended = true } }
    child.attach(worker, { dispose: async () => {} })
    worker.onmessage?.({ data: { type: 'started', takesSignals } } as never)
    return { child, worker, posted, ended: () => ended }
  }
  const report = (worker: WorkerLike, signal: string): void => {
    worker.onmessage?.({ data: { type: 'ipc', message: { cmd: 'NODE_ORIVON_SIGNALS', signal, listening: true } } } as never)
  }

  it('never counts for SIGKILL', () => {
    const { child, worker, posted, ended } = running(false)
    report(worker, 'SIGKILL')
    expect(child.kill('SIGKILL')).toBe(true)
    expect(posted).not.toContainEqual(expect.objectContaining({ type: 'ipc' }))
    return vi.waitFor(() => { expect(ended()).toBe(true) })
  })

  it('leaves a program that takes signals through its kernel to be killed there', () => {
    const { child, worker, posted } = running(true)
    report(worker, 'SIGKILL')
    child.kill('SIGKILL')
    expect(posted).toContainEqual({ type: 'signal', signal: 9 })
  })

  it('still counts for a signal a program may handle', () => {
    const { child, worker, posted } = running(false)
    report(worker, 'SIGTERM')
    child.kill('SIGTERM')
    expect(posted).toContainEqual(expect.objectContaining({ type: 'ipc' }))
  })
})

describe('a Worker that fails before it runs the child', () => {
  /** A child attached to a Worker that has not run it yet. */
  function attached (script?: string): { child: ChildOfWorker, worker: WorkerLike } {
    const options: ChildOptions = { spawnfile: 'node', spawnargs: ['node', '/child.js'], stdio: ['ignore', 'ignore', 'ignore'], ipc: false, serialization: 'json', ...(script === undefined ? {} : { script }) }
    const child = new ChildOfWorker(options)
    const worker: WorkerLike = { onmessage: null, onerror: null, postMessage: () => {}, terminate: () => {} }
    child.attach(worker, { dispose: async () => {} })
    return { child, worker }
  }

  it('passes on the reason the browser gave, and says it gave none when its error event has no message', async () => {
    const cases: Array<[string | undefined, string | undefined, string]> = [
      ['Uncaught SyntaxError: Unexpected token \'<\'', undefined, "the child's Worker failed to start: Uncaught SyntaxError: Unexpected token '<'"],
      [undefined, undefined, "the child's Worker failed to start and the browser gave no reason"],
      ['', undefined, "the child's Worker failed to start and the browser gave no reason"],
      // A Worker that loads a script of the site: the sentence names it, and the two things a porter can check.
      [undefined, `${ORIGIN}/runtime.js`, `the child's Worker failed to start and the browser gave no reason: check that the host serves ${ORIGIN}/runtime.js, and the headers it sends`]
    ]
    for (const [message, script, said] of cases) {
      const { child, worker } = attached(script)
      const order = events(child)
      const failure = new Promise((resolve) => child.once('error', resolve))
      worker.onerror?.({ preventDefault: () => {}, message } as unknown as ErrorEvent)
      expect(await failure).toMatchObject({ code: 'ENOEXEC', message: said })
      expect(await order).toEqual(['error ENOEXEC', 'close -8 null'])
    }
  })
})
