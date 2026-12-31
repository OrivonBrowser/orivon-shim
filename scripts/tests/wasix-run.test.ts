// `wasix-run.mjs` ends its program and takes its own folder with it when it is told to end or its parent goes, so that
// nothing it started stays behind holding a port.

import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Duplex, Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { fixture } from '../../src/shim/wasix/tests/support/fixture.js'

const script = fileURLToPath(new URL('../wasix-run.mjs', import.meta.url))
let folder = ''
let program = ''
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'wasix-run-test-'))
  program = join(folder, 'program.wasm')
  writeFileSync(program, fixture('program'))
})
afterAll(() => { rmSync(folder, { recursive: true, force: true }) })
beforeEach(() => { for (const name of roots()) rmSync(join(folder, name), { recursive: true, force: true }) })

/** `echo` answers what it reads and waits for more: it runs until it is ended, as long as its input is open. */
const args = (): string[] => [script, program, 'echo']
const environment = (): NodeJS.ProcessEnv => ({ ...process.env, TMPDIR: folder })
const roots = (): string[] => readdirSync(folder).filter((name) => name.startsWith('orivon-wasix-root-'))

/** Resolves once the program has answered, so it is running. */
async function running (child: ChildProcess): Promise<void> {
  child.stdin?.write('x\n')
  await new Promise((resolve) => child.stdout?.once('data', resolve))
}

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch { return false }
}

describe.skipIf(process.platform === 'win32')('wasix-run', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)('ends its program and removes its folder on %s', async (signal) => {
    const child = spawn(process.execPath, args(), { env: environment(), stdio: ['pipe', 'pipe', 'inherit'] })
    await running(child)
    expect(roots()).toHaveLength(1)
    const ended = new Promise((resolve) => child.once('exit', (code, by) => resolve({ code, by })))
    child.kill(signal)
    expect(await ended).toEqual({ code: signal === 'SIGTERM' ? 143 : 130, by: null })
    expect(roots()).toEqual([])
  }, 60_000)

  it('ends when its parent goes', async () => {
    // Its input is a pipe it holds both ends of and its output a file: neither ends with the parent.
    const input = join(folder, 'input')
    const output = join(folder, 'output')
    execFileSync('mkfifo', [input])
    const parent = spawn(process.execPath, ['-e', `
      const fs = require('node:fs')
      const input = fs.openSync(${JSON.stringify(input)}, 'r+')
      fs.writeSync(input, 'x\\n')
      const child = require('node:child_process').spawn(process.execPath, ${JSON.stringify(args())}, { stdio: [input, fs.openSync(${JSON.stringify(output)}, 'w'), 'ignore'] })
      process.stdout.write(String(child.pid))
      setInterval(() => {}, 1000)
    `], { env: environment(), stdio: ['ignore', 'pipe', 'inherit'] })
    const pid = await new Promise<number>((resolve) => parent.stdout.once('data', (data) => resolve(Number(data))))
    try {
      await expect.poll(() => existsSync(output) && readFileSync(output, 'utf8'), { timeout: 30_000 }).toBe('x\n')
      parent.kill('SIGKILL')
      await expect.poll(() => alive(pid), { timeout: 15_000 }).toBe(false)
      expect(roots()).toEqual([])
    } finally {
      if (alive(pid)) process.kill(pid, 'SIGKILL')
    }
  }, 60_000)
})

describe('a file redirected to the input', () => {
  // The input is a stream that cannot seek: said to be a file, it fails every program that seeks in one.
  it('is not said to be a file the program can seek in', () => {
    const kind = join(folder, 'stdin-kind.wasm')
    const input = join(folder, 'redirected')
    writeFileSync(kind, fixture('stdin-kind'))
    writeFileSync(input, 'x\n')
    const fd = openSync(input, 'r')
    try {
      const { status, stdout } = spawnSync(process.execPath, [script, kind], { env: environment(), stdio: [fd, 'pipe', 'inherit'], encoding: 'utf8' })
      expect({ status, stdout }).toEqual({ status: 0, stdout: 'consistent\n' })
    } finally {
      closeSync(fd)
    }
  }, 60_000)
})

describe('what the host has to say', () => {
  const crashed = (env: NodeJS.ProcessEnv): string => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [script, program, 'trap'], { env: { ...environment(), ...env }, encoding: 'utf8' })
    expect({ status, stdout }).toEqual({ status: 134, stdout: '' })
    return stderr
  }

  it('stays out of the stderr of a program whose stderr is read', () => {
    expect(crashed({ ORIVON_WASIX_NOTES: undefined })).toBe('about to trap\n')
  }, 60_000)

  it('is there with ORIVON_WASIX_NOTES=1', () => {
    expect(crashed({ ORIVON_WASIX_NOTES: '1' })).toMatch(/^about to trap\norivon WASIX host: .* ended by SIGABRT after: RuntimeError: unreachable/)
  }, 60_000)
})

describe('wasix-run --fd3', () => {
  const children: ChildProcess[] = []
  // One a failed test leaves would keep the run from ending.
  afterEach(() => { for (const child of children.splice(0)) child.kill('SIGKILL') })
  const fdThree = (what: string, stdio: Array<'overlapped' | 'ignore'>, extra: NodeJS.ProcessEnv = {}): ChildProcess => {
    const bytes = join(folder, 'fd-three.wasm')
    writeFileSync(bytes, fixture('fd-three', 'asyncify'))
    const child = spawn(process.execPath, [script, '--fd3', bytes, what], { env: { ...environment(), ...extra }, stdio: ['ignore', 'pipe', 'pipe', ...stdio] })
    children.push(child)
    return child
  }
  const all = async (stream: unknown): Promise<Buffer> => {
    // Taken as it comes, never paused. On Windows, libuv 1.51 (Node 24.11's) can stop this whole process for good in the
    // read of a pipe that is paused and read again, as `for await` does, and then no time limit here fires.
    const parts: Buffer[] = []
    const readable = stream as Readable
    readable.on('data', (part: Buffer) => { parts.push(part) })
    await new Promise((resolve, reject) => { readable.once('end', resolve).once('error', reject) })
    return Buffer.concat(parts)
  }
  const ended = async (child: ChildProcess): Promise<number | null> => await new Promise((resolve) => child.once('close', (code) => { resolve(code) }))

  /** Ends a run whose stream stands still, and says so: a test that waits for it for ever tells nothing of where it stood. */
  const unlessStill = async <T>(child: ChildProcess, moved: () => number, work: Promise<T>): Promise<T> => {
    let last = -1
    let timer: NodeJS.Timeout | undefined
    const still = new Promise<never>((_resolve, reject) => {
      timer = setInterval(() => {
        if (moved() !== last) { last = moved(); return }
        child.kill('SIGKILL')
        reject(new Error(`the stream at descriptor 3 stood still for 20 s with ${String(last)} bytes back`))
      }, 20_000)
    })
    try { return await Promise.race([work, still]) } finally { clearInterval(timer) }
  }

  it('gives the program this process\'s stream at descriptor 3, both ways, each end heard', async () => {
    const child = fdThree('echo', ['overlapped'])
    const status = ended(child)
    const stream = child.stdio[3] as Duplex
    const sent = Buffer.from(Array.from({ length: 3 << 20 }, (_, at) => at * 7))
    if (process.platform === 'win32') {
      // A pipe of Windows has no half that closes alone: what comes back after the end is lost, so the end is told once all is back.
      let left = sent.length
      stream.on('data', (part: Buffer) => { left -= part.length; if (left === 0) stream.end() })
      stream.write(sent)
    } else stream.end(sent)
    let got = 0
    stream.on('data', (part: Buffer) => { got += part.length })
    const [back, out] = await unlessStill(child, () => got, Promise.all([all(stream), all(child.stdout), all(child.stderr)]))
    expect(back.equals(sent)).toBe(true)
    expect(out.toString()).toContain('fd 3 O_RDWR, socket 1\n')
    expect(out.toString()).toContain(`echoed ${String(sent.length)}\n`)
    expect(await status).toBe(0)
  }, 60_000)

  it('has given over what the program wrote last when it ends', async () => {
    const child = fdThree('leave', ['overlapped'])
    const status = ended(child)
    const [back] = await Promise.all([all(child.stdio[3]), all(child.stdout), all(child.stderr)])
    expect(back.toString()).toBe('last words')
    expect(await status).toBe(7)
  }, 60_000)

  it('ends the program\'s input when the stream breaks, with something unread in it', async () => {
    const child = fdThree('echo', ['overlapped'])
    const status = ended(child)
    const stream = child.stdio[3] as Duplex
    stream.on('error', () => {})
    stream.write(Buffer.alloc(100_000, 1))
    // What comes back is left unread, so that closing the stream breaks it for the program rather than ending it.
    setTimeout(() => { stream.destroy() }, 3000)
    const [out] = await unlessStill(child, () => 0, Promise.all([all(child.stdout), all(child.stderr)]))
    expect(out.toString()).toContain('echoed ')
    expect(await status).toBe(0)
  }, 60_000)

  // A pipe of Windows has no half that closes alone: the end this test sends closes it whole, and nothing stands.
  it.skipIf(process.platform === 'win32')('leaves a stream that takes nothing once the program has ended, and says so', async () => {
    const child = fdThree('echo', ['overlapped'], { ORIVON_WASIX_FD3_SECONDS: '2' })
    const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => { resolve(code) }))
    const stream = child.stdio[3] as Duplex
    stream.on('error', () => {})
    stream.end(Buffer.alloc(300_000, 1))
    let err = ''
    child.stderr?.on('data', (part: Buffer) => { err += part.toString() })
    child.stdout?.resume()
    expect(await unlessStill(child, () => err.length, exited)).toBe(0)
    expect(err).toContain('took nothing for 2 s after the program ended')
  }, 60_000)

  it('says what it needs where there is no such stream', async () => {
    const child = fdThree('echo', ['ignore'])
    const status = ended(child)
    const [, err] = await Promise.all([all(child.stdout), all(child.stderr)])
    expect(err.toString()).toContain('--fd3 needs a two-way stream at descriptor 3')
    expect(await status).toBe(64)
  }, 60_000)
})
