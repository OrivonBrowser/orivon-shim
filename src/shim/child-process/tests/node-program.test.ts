// `node` as a program, the parent's end of a signal, descriptors and streams as
// `stdio`, `_forkChild` and `execve`, over the real Worker runtime run in
// process (support/in-process-worker.ts) and held beside Node's own answers.

import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type ShimProcess } from '../../globals.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import * as fs from '../../fs/fs.js'
import { _forkChild, type ChildProcess, fork, spawn } from '../index.js'
import { isNodePath, nodeArguments, parseNodeArguments } from '../node-program.js'
import { installSignals } from '../../child-signals.js'
import { forkModules } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://app.test'
let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  vi.stubGlobal('fetch', async (url: string) => forkModules.has(url) ? new Response('', { headers: { 'content-type': 'text/javascript' } }) : new Response(null, { status: 404 }))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  forkModules.clear()
  await disk.cleanup()
})

function closed (child: ChildProcess): Promise<{ code: number | null, signal: string | null, error?: string }> {
  let error: string | undefined
  child.on('error', (failure: { code?: string }) => { error = failure.code })
  return new Promise((resolve) => child.on('close', (code, signal) => { resolve({ code, signal, ...(error === undefined ? {} : { error }) }) }))
}

function output (child: ChildProcess): () => string {
  let text = ''
  child.stdout?.on('data', (chunk: Buffer) => { text += chunk.toString() })
  return () => text
}

type Scope = { process: ShimProcess & { send: (message: unknown) => void, argv: string[] } }
const printsArguments = (scope: unknown): void => { const { process } = scope as Scope; process.stdout.write(JSON.stringify(process.argv.slice(1))) }

describe('node as a program', () => {
  it('knows the names Node goes by', () => {
    for (const name of ['node', 'node.exe', '/usr/local/bin/node', '/usr/bin/node']) expect(isNodePath(name)).toBe(true)
    expect(nodeArguments('/usr/bin/env', ['node', 'a.js'])).toEqual(['a.js'])
    expect(nodeArguments('/bin/env', ['node'])).toBeUndefined()
    expect(nodeArguments('deno', ['a.js'])).toBeUndefined()
  })

  it('splits the flags from the script and its arguments as Node does', () => {
    const argv = (args: string[]): { argv: string[], execArgv: string[] } => JSON.parse(execFileSync(process.execPath, [...args], { encoding: 'utf8' }))
    const print = 'JSON.stringify({ argv: process.argv.slice(1), execArgv: process.execArgv })'
    for (const args of [['--no-warnings', '-p', print, 'x', '-y'], ['-r', 'node:os', '-p', print], ['-p', print, '--', '-z']]) {
      const node = argv(args)
      const read = parseNodeArguments(args)
      expect({ argv: read.args, execArgv: read.execArgv }).toEqual(node)
    }
  })

  it.each([['process.execPath', '/usr/local/bin/node'], ['node', 'node'], ['node.exe', 'node.exe']])('runs a script the site serves, spawned as %s', async (_name, command) => {
    forkModules.set(`${ORIGIN}/script.js`, printsArguments)
    const child = spawn(command, ['script.js', 'a', 'b'])
    const text = output(child)
    expect(await closed(child)).toEqual({ code: 0, signal: null })
    expect(JSON.parse(text())).toEqual(['/script.js', 'a', 'b'])
    expect(child.spawnargs).toEqual([command, 'script.js', 'a', 'b'])
  })

  it.each([['a backslash', '/\\other.test/x.js'], ['a tab', '/\t/other.test/x.js'], ['a line break', '/\n/other.test/x.js']])('asks only the app\'s own origin for a script whose name holds %s', async (_name, script) => {
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string) => { asked.push(url); return new Response(null, { status: 404 }) })
    const child = spawn('node', [script])
    await closed(child)
    expect(asked.length).toBeGreaterThan(0)
    expect(asked.map((url) => new URL(url).origin)).toEqual(asked.map(() => ORIGIN))
  })

  it('answers --version with no Worker, and takes env and /usr/bin/env', async () => {
    const child = spawn('/usr/bin/env', ['node', '--version'])
    const text = output(child)
    expect(await closed(child)).toEqual({ code: 0, signal: null })
    expect(text()).toMatch(/^v\d+\.\d+\.\d+\n$/)
  })

  it('opens a channel for \'ipc\' in stdio, as fork does', async () => {
    forkModules.set(`${ORIGIN}/talk.js`, (scope) => {
      const { process } = scope as unknown as Scope
      process.on('message', (message) => { process.send({ got: message }); (process as unknown as { disconnect: () => void }).disconnect() })
    })
    const child = spawn('node', ['talk.js'], { stdio: ['pipe', 'pipe', 'pipe', 'ipc'] })
    const reply = new Promise((resolve) => child.once('message', resolve))
    child.send({ n: 1 })
    expect(await reply).toEqual({ got: { n: 1 } })
  })

  it('fails ENOENT for a string where the site serves no runner, and for a missing cwd', async () => {
    expect(await closed(spawn('node', ['-e', '1']))).toMatchObject({ error: 'ENOENT' })
    expect(await closed(spawn('node', ['-v'], { cwd: `${VIRTUAL_ROOT}/nowhere` }))).toMatchObject({ error: 'ENOENT' })
    expect(await closed(fork('/x.js', [], { cwd: `${VIRTUAL_ROOT}/nowhere` }))).toMatchObject({ error: 'ENOENT' })
  })
})

describe('descriptors and streams as stdio', () => {
  it('writes a child\'s output into a file\'s descriptor, both streams in order, before exit', async () => {
    forkModules.set(`${ORIGIN}/writes.js`, (scope) => {
      const { process } = scope as unknown as Scope
      process.stdout.write('one\n')
      process.stderr.write('two\n')
      process.stdout.write('three\n')
    })
    const handle = await fs.promises.open(`${VIRTUAL_ROOT}/out.log`, 'a')
    const child = spawn(process.execPath, ['writes.js'], { stdio: ['ignore', handle.fd, handle.fd] })
    expect(child.stdout).toBeNull()
    await new Promise((resolve) => child.on('exit', resolve))
    expect(await disk.readRealFile('out.log')).toBe('one\ntwo\nthree\n')
    await handle.close()
  })

  it('pipes one child\'s output into the next child\'s input', async () => {
    forkModules.set(`${ORIGIN}/says.js`, (scope) => { (scope as unknown as Scope).process.stdout.write('piped') })
    forkModules.set(`${ORIGIN}/hears.js`, (scope) => {
      const { process } = scope as unknown as { process: { stdin: NodeJS.ReadableStream, stdout: { write: (text: string) => void } } }
      process.stdin.on('data', (chunk) => { process.stdout.write(`heard ${String(chunk)}`) })
    })
    const first = spawn('node', ['says.js'])
    const second = spawn('node', ['hears.js'], { stdio: [first.stdout as object, 'pipe', 'pipe'] })
    const text = output(second)
    await closed(second)
    expect(text()).toBe('heard piped')
  })

  it('refuses at the call what Node refuses', () => {
    for (const stdio of ['foo', [{}], ['ipc', 'ipc'], [-1]]) {
      expect(() => spawn('node', [], { stdio: stdio as 'pipe' })).toThrow(expect.objectContaining({ code: stdio[0] === 'ipc' ? 'ERR_IPC_ONE_PIPE' : 'ERR_INVALID_ARG_VALUE' }))
    }
  })
})

describe('a signal to a child that listens for it', () => {
  it('reaches its listener, which decides how the child ends; SIGKILL ends it at once', async () => {
    forkModules.set(`${ORIGIN}/graceful.js`, (scope) => {
      const { process } = scope as unknown as Scope
      installSignals(process)
      process.on('SIGTERM', (name) => { process.stdout.write(`got ${String(name)}`, () => { try { process.exit(7) } catch {} }) })
      process.on('message', () => {})
      process.send('ready')
    })
    const child = fork('/graceful.js', [], { silent: true })
    const text = output(child)
    await new Promise((resolve) => child.once('message', resolve))
    expect(child.kill()).toBe(true)
    expect(child.killed).toBe(true)
    expect(await closed(child)).toEqual({ code: 7, signal: null })
    expect(text()).toBe('got SIGTERM')

    const other = fork('/graceful.js', [], { silent: true })
    await new Promise((resolve) => other.once('message', resolve))
    other.kill('SIGKILL')
    expect(await closed(other)).toEqual({ code: null, signal: 'SIGKILL' })
  })
})

/** A fresh shim process of its own. */
function shimProcess (): ShimProcess & Record<string, unknown> {
  const target = {} as GlobalsTarget
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  return target.process as ShimProcess & Record<string, unknown>
}

function caught (run: () => unknown): { name: string, code?: string, message: string } {
  try { run() } catch (error) { const { name, code, message } = error as Error & { code?: string }; return { name, ...(code === undefined ? {} : { code }), message } }
  return { name: 'nothing thrown', message: '' }
}

describe('process.execve', () => {
  // Node on Windows refuses execve before it reads the arguments.
  it.skipIf(process.platform === 'win32')('checks its arguments with Node\'s errors, then says the platform cannot', () => {
    const proc = shimProcess()
    Object.assign(proc, { emitWarning: () => {} })
    const node = (source: string): unknown => JSON.parse(execFileSync(process.execPath, ['--no-warnings', '-e', `try { ${source} } catch (e) { console.log(JSON.stringify({ name: e.name, code: e.code, message: e.message })) }`], { encoding: 'utf8' }))
    const execve = proc.execve as unknown as (...args: unknown[]) => never
    for (const source of ['process.execve(1)', 'process.execve("/x", {})', 'process.execve("/x", [1])', 'process.execve("/x", [], 2)', 'process.execve("/x", [], { A: 1 })']) {
      // eslint-disable-next-line no-new-func
      expect(caught(() => new Function('process', source)({ execve }))).toEqual(node(source))
    }
    expect(caught(() => execve('/bin/true'))).toMatchObject({ name: 'TypeError', code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' })
    expect(execve.length).toBe(1)
  })
})

describe('_forkChild', () => {
  // The error of a descriptor that is none is the host's.
  it.skipIf(process.platform === 'win32')('gives process a channel that carries nothing, failing each send as Node\'s does over a descriptor that is none', async () => {
    const script = `
      const out = []
      process.on('error', (e) => out.push(['error', e.code, e.message]))
      process.on('disconnect', () => out.push(['disconnect', process.connected, process.channel]))
      require('child_process')._forkChild(100, 'json')
      out.push([process.connected, typeof process.send, typeof process.channel, process.send(1)])
      setTimeout(() => { process.send(2, (e) => { out.push(['callback', e.code, e.message]); process.disconnect(); process.disconnect(); setTimeout(() => console.log(JSON.stringify(out)), 5) }) }, 5)
    `
    const node = JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }))
    const proc = shimProcess()
    vi.stubGlobal('process', Object.assign(proc, { nextTick: queueMicrotask }))
    const lines: string[] = []
    // eslint-disable-next-line no-new-func
    new Function('process', 'require', 'console', script)(proc, () => ({ _forkChild }), { log: (line: string) => lines.push(line) })
    await vi.waitFor(() => { expect(lines).toHaveLength(1) })
    vi.unstubAllGlobals()
    expect(JSON.parse(lines[0] as string)).toEqual(node)
  })
})
