// `spawn` with `inPage`: a program the site serves, run in the page (support/program-site.ts).

import { once } from 'node:events'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Duplex } from 'node:stream'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { type ChildProcess, execFileSync, spawn, spawnSync } from '../index.js'
import { runnable } from '../../wasix/kernel/programs/prepare.js'
import { DATA, data, extra, fetched, inPage, live, openPage, PROGRAM, program, removeSite, root, served, setUpSite, sha256, spawns } from './support/program-site.js'

vi.mock('../../worker/launch.js', async (original) => ({
  ...await original<typeof import('../../worker/launch.js')>(),
  loadChildRuntime: () => undefined,
  createChildWorker: (await import('./support/program-site.js')).newKernel
}))

beforeAll(setUpSite, 60_000)
afterAll(removeSite)
beforeEach(async () => { await openPage() })
/** The Worker of a program that is over closes itself, and the page ends it a second later (../../worker/end-later.ts). */
const noneLeft = async (): Promise<void> => { await vi.waitFor(() => { expect(live).toBe(0) }, 10_000) }
afterEach(async () => {
  await noneLeft()
  vi.unstubAllGlobals()
})

const PIPED = ['pipe', 'pipe', 'pipe', 'pipe'] as const
type Options = Parameters<typeof spawn>[2]

/** `tool <data> <what...>`, with a stream to the page at descriptor 3. */
function start (what: readonly string[] = [], options: Options = {}, command = PROGRAM): { child: ChildProcess, fd3: Duplex } {
  const child = spawn(command, [DATA, ...what], { argv0: 'tool', env: {}, stdio: [...PIPED], inPage: inPage(), ...options })
  return { child, fd3: child.stdio[3] as unknown as Duplex }
}

function collect (stream: NodeJS.ReadableStream | null): () => Buffer {
  const chunks: Buffer[] = []
  stream?.on('data', (chunk: Buffer) => chunks.push(chunk))
  return () => Buffer.concat(chunks)
}

function counted (length: number): Buffer {
  const bytes = Buffer.alloc(length)
  for (let at = 0; at < length; at++) bytes[at] = at & 0xff
  return bytes
}

const closed = async (child: ChildProcess): Promise<[number | null, string | null]> => await once(child, 'close') as [number | null, string | null]

/** What a refused start says: the events in order, and the error. */
async function refused (child: ChildProcess): Promise<{ events: string[], error: Error & Record<string, unknown> }> {
  const events: string[] = []
  let error: (Error & Record<string, unknown>) | undefined
  child.on('error', (got) => { events.push('error'); error = got as Error & Record<string, unknown> })
  child.on('exit', () => { events.push('exit') })
  await new Promise<void>((resolve) => { child.on('close', () => { events.push('close'); resolve() }) })
  return { events, error: error as Error & Record<string, unknown> }
}

describe('a program spawned in the page', () => {
  it('is started with its arguments, in the app\'s folder, with its file there read-only', async () => {
    const { child } = start(['info', 'two words'])
    const out = collect(child.stdout)
    const err = collect(child.stderr)
    expect(await closed(child)).toEqual([0, null])
    expect(out().toString().split('\n')).toEqual([
      'argv 0 tool', `argv 1 ${DATA}`, 'argv 2 info', 'argv 3 two words',
      'cwd /orivon/app', 'file the file', 'file to write refused', 'file to remove refused', 'a file in its folder written', ''
    ])
    expect(err().toString()).toBe('to stderr\n')
    expect(readFileSync(join(root, 'made.txt'), 'utf8')).toBe('kept')
  })

  it('is given every file of the start, and nothing where one is not the listed one', async () => {
    const files = [{ path: DATA, url: '/files/tool.data', sha256: sha256(data) }, { path: '/orivon/app/extra', url: '/files/extra', sha256: sha256(extra) }]
    const { child } = start(['info'], { inPage: inPage(files) })
    child.stdout?.resume()
    child.stderr?.resume()
    expect(await closed(child)).toEqual([0, null])
    expect(spawns.at(-1)?.files?.map(({ path, bytes }) => [path, new TextDecoder().decode(bytes)])).toEqual([['tool.data', 'the file'], ['extra', 'its bytecode']])
    served.set('/files/extra', new TextEncoder().encode('other bytes'))
    try {
      const other = sha256(new TextEncoder().encode('never served'))
      const { events, error } = await refused(start(['info'], { inPage: inPage([{ path: '/orivon/app/extra', url: '/files/extra', sha256: other }]) }).child)
      expect(events).toEqual(['error', 'close'])
      expect(error).toMatchObject({ code: 'ENOENT', orivonCode: 'unavailable' })
      expect(error.message).toContain('its SHA-256 differs')
      expect(error.message).toContain('/orivon/app/extra')
    } finally {
      served.set('/files/extra', extra)
    }
  })

  it('leaves the reading to the Worker where asked, the first time, and checks the files all the same', async () => {
    // A page that holds nothing of the program yet: the tests before this one have filled this one.
    vi.resetModules()
    let { spawn: fresh } = await import('../index.js')
    const start1 = async (): Promise<string[]> => {
      const child = fresh(PROGRAM, [DATA, 'info'], { argv0: 'tool', env: {}, stdio: [...PIPED], inPage: { ...inPage(), ahead: true } }) as unknown as ChildProcess
      const out = collect(child.stdout)
      child.stderr?.resume()
      expect(await closed(child)).toEqual([0, null])
      return out().toString().split('\n')
    }
    const lines = await start1()
    expect(lines).toContain('file the file')
    expect(spawns.at(-1)).toMatchObject({ filesAhead: true, files: [] })
    expect(spawns.at(-1)?.program).not.toHaveProperty('bytes')
    // The page holds the module now, so a later start is as any other.
    expect(await start1()).toEqual(lines)
    expect(spawns.at(-1)?.filesAhead).toBeUndefined()

    vi.resetModules()
    ;({ spawn: fresh } = await import('../index.js'))
    const files = [{ path: DATA, url: '/files/extra', sha256: sha256(data) }]
    const { error } = await refused(fresh(PROGRAM, [DATA], { stdio: [...PIPED], inPage: { sha256: sha256(program), ahead: true, files } }) as unknown as ChildProcess)
    expect(error.message).toContain('its SHA-256 differs')
  })

  it('numbers the child, whose parent is the page', async () => {
    const before = spawns.length
    const two = [start(['info']).child, start(['info']).child]
    for (const child of two) { child.stdout?.resume(); child.stderr?.resume() }
    await Promise.all(two.map(closed))
    const started = spawns.slice(before)
    expect(started.map((spawn) => spawn.ppid)).toEqual([process.pid, process.pid])
    expect(started.map((spawn) => spawn.pid)).toEqual(two.map((child) => child.pid))
    expect(new Set([process.pid, ...two.map((child) => child.pid)]).size).toBe(3)
  })

  it('makes the folder it runs in, which the app\'s source tree is not on disk', async () => {
    const { child } = start(['info'], { cwd: '/orivon/app/.made/here' })
    const out = collect(child.stdout)
    child.stderr?.resume()
    expect(await closed(child)).toEqual([0, null])
    expect(statSync(join(root, '.made/here')).isDirectory()).toBe(true)
    expect(out().toString()).toContain('cwd /orivon/app/.made/here\n')
    expect(out().toString()).toContain('file the file\n')
  })

  it('carries 10 MB each way at descriptor 3 to a slow reader, holding the writer back', async () => {
    const { child, fd3 } = start()
    const done = closed(child)
    const sent = counted(10 * 1024 * 1024)
    let written = false
    fd3.end(sent, () => { written = true })
    await new Promise((resolve) => { setTimeout(resolve, 300) })
    expect(written).toBe(false)
    const back: Buffer[] = []
    for await (const chunk of fd3) back.push(chunk as Buffer)
    expect(Buffer.concat(back).equals(sent)).toBe(true)
    expect(await done).toEqual([0, null])
  }, 60_000)

  it('takes stdin, holding its writer back, and reports the exit code', async () => {
    const { child } = start(['stdin'])
    const done = closed(child)
    const sent = counted(2 * 1024 * 1024)
    let written = false
    child.stdin?.end(sent, () => { written = true })
    await new Promise((resolve) => { setTimeout(resolve, 200) })
    expect(written).toBe(false)
    const out = collect(child.stdout)
    expect(await done).toEqual([3, null])
    expect(out().equals(sent)).toBe(true)
    expect(written).toBe(true)
  })

  it('has given over what the program wrote last by the time it closes', async () => {
    const { child, fd3 } = start(['last'])
    const back = collect(fd3)
    const out = collect(child.stdout)
    expect(await closed(child)).toEqual([5, null])
    expect(back().equals(counted(300_000))).toBe(true)
    expect(out().equals(counted(300_000))).toBe(true)
  })

  it('closes with stdout and stderr destroyed', async () => {
    const { child, fd3 } = start(['flood'])
    child.stdout?.destroy()
    child.stderr?.destroy()
    const through = collect(fd3)
    expect(await closed(child)).toEqual([0, null])
    expect(through().toString()).toBe('through')
  })

  it('ends a program that crashes with its signal, its last words on stderr', async () => {
    const { child } = start(['crash'])
    child.stdout?.resume()
    const err = collect(child.stderr)
    expect(await closed(child)).toEqual([null, 'SIGABRT'])
    expect(err().toString()).toContain('going down')
  })

  it.each(['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGHUP'] as const)('is ended by %s while it waits, and says so', async (signal) => {
    const { child, fd3 } = start(['wait'])
    const [said] = await once(fd3, 'data') as [Buffer]
    expect(said.toString()).toBe('waiting')
    fd3.resume()
    const done = closed(child)
    expect(child.kill(signal)).toBe(true)
    expect(await done).toEqual([null, signal])
    expect(child.kill()).toBe(false)
  })

  it('ends a program that only computes when it is killed', async () => {
    const { child, fd3 } = start(['spin'])
    await once(fd3, 'data')
    const done = closed(child)
    child.kill()
    expect((await done)[1]).toBe('SIGTERM')
  })

  it('ends one killed while it is starting', async () => {
    const { child } = start(['wait'])
    const done = closed(child)
    child.kill()
    expect(await done).toEqual([null, 'SIGTERM'])
  })

  it('starts twenty times with nothing left behind, fetching and compiling the program once', async () => {
    // A program of its own bytes, so that no test before this one has read it.
    const own = new Uint8Array([...served.get(PROGRAM) as Uint8Array, 0, 1, 0])
    served.set('/twenty.wasm', own)
    fetched.length = 0
    spawns.length = 0
    for (let at = 0; at < 20; at++) {
      const { child, fd3 } = start([], { inPage: inPage(undefined, own) }, '/twenty.wasm')
      const back = collect(fd3)
      const done = closed(child)
      fd3.end(`start ${String(at)}`)
      expect(await done).toEqual([0, null])
      expect(back().toString()).toBe(`start ${String(at)}`)
    }
    expect(fetched.filter((path) => path === '/twenty.wasm')).toHaveLength(1)
    // Compiled by the first start's Worker, never by the page.
    expect(spawns.map((spawn) => spawn.program.kind === 'threaded' && spawn.program.prepared !== undefined)).toEqual([false, ...new Array<boolean>(19).fill(true)])
  }, 60_000)
})

describe('a program published rewritten', () => {
  it('is compiled by the page from the answer as it arrives, and the Worker runs that', async () => {
    const ready = runnable(served.get(PROGRAM) as Uint8Array)
    served.set('/ready.wasm', ready)
    spawns.length = 0
    const { child, fd3 } = start([], { inPage: inPage(undefined, ready) }, '/ready.wasm')
    const back = collect(fd3)
    const done = closed(child)
    fd3.end('again')
    expect(await done).toEqual([0, null])
    expect(back().toString()).toBe('again')
    expect(spawns.map((spawn) => spawn.program.kind === 'threaded' && spawn.program.prepared !== undefined)).toEqual([true])
  }, 60_000)
})

describe('a program with a gzip copy', () => {
  it('is read from the copy, and checked against the program\'s own hash', async () => {
    const own = new Uint8Array([...served.get(PROGRAM) as Uint8Array, 0, 2, 1, 65])
    served.set('/packed.wasm', own)
    served.set('/packed.wasm.gz', gzipSync(own))
    fetched.length = 0
    const { child, fd3 } = start([], { inPage: { ...inPage(undefined, own), gzip: '/packed.wasm.gz' } }, '/packed.wasm')
    const back = collect(fd3)
    const done = closed(child)
    fd3.end('packed')
    expect(await done).toEqual([0, null])
    expect(back().toString()).toBe('packed')
    expect(fetched).toContain('/packed.wasm.gz')
  }, 60_000)
})

describe('a program served as its gzip copy alone', () => {
  it('is never asked for at its own path, and is checked against its hash', async () => {
    const ready = runnable(served.get(PROGRAM) as Uint8Array)
    served.set('/only.wasm.gz', gzipSync(ready))
    fetched.length = 0
    spawns.length = 0
    const { child, fd3 } = start([], { inPage: { ...inPage(undefined, ready), gzip: '/only.wasm.gz', gzipOnly: true } }, '/only.wasm')
    const back = collect(fd3)
    const done = closed(child)
    fd3.end('only')
    expect(await done).toEqual([0, null])
    expect(back().toString()).toBe('only')
    expect(fetched).toContain('/only.wasm.gz')
    expect(fetched).not.toContain('/only.wasm')
    // Compiled by the page from the stream, as a plain answer is.
    expect(spawns.map((spawn) => spawn.program.kind === 'threaded' && spawn.program.prepared !== undefined)).toEqual([true])
  }, 60_000)

  it('is refused without the copy\'s address', () => {
    expect(() => spawn(PROGRAM, [], { inPage: { ...inPage(), gzipOnly: true } as never })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }) as Error)
  })
})

describe('a start that is refused', () => {
  it.each([
    ['a program the site does not serve', '/none.wasm', inPage(), 'the site answered 404'],
    ['a program that is not the listed one', PROGRAM, inPage([], data), 'its SHA-256 differs']
  ])('is error then close, for %s', async (_why, command, option, reason) => {
    const { events, error } = await refused(start([], { inPage: option }, command).child)
    expect(events).toEqual(['error', 'close'])
    expect(error).toMatchObject({ code: 'ENOENT', errno: -2, syscall: `spawn ${command}`, path: command, orivonCode: 'unavailable' })
    expect(error.message).toContain(reason)
  })

  it('names a program that is not a WASIX one', async () => {
    const other = new TextEncoder().encode('#!/bin/sh\n')
    served.set('/script.wasm', other)
    const { events, error } = await refused(start([], { inPage: inPage([], other) }, '/script.wasm').child)
    expect(events).toEqual(['error', 'close'])
    expect(error.message).toContain('is not a WASIX program')
  })

  it('says a page that is not cross-origin isolated cannot run it', async () => {
    vi.stubGlobal('crossOriginIsolated', false)
    const { error } = await refused(start().child)
    expect(error).toMatchObject({ code: 'ENOENT', orivonCode: 'unavailable' })
    expect(error.message).toContain('crossOriginIsolated')
  })

  it('says a page with no orivon has nothing to run it on', async () => {
    vi.stubGlobal('orivon', undefined)
    const { events, error } = await refused(start().child)
    expect(events).toEqual(['error', 'close'])
    expect(error.code).toBe('ENOENT')
  })

  it.each([
    ['not an object', 'yes'],
    ['with no hash', {}],
    ['with a hash that is none', { sha256: 'ABC' }],
    ['with files that are no list', { sha256: 'a'.repeat(64), files: {} }],
    ['with a file outside the app', { sha256: 'a'.repeat(64), files: [{ path: '/etc/x', url: '/x', sha256: 'a'.repeat(64) }] }],
    ['with a path that climbs', { sha256: 'a'.repeat(64), files: [{ path: '/orivon/app/../x', url: '/x', sha256: 'a'.repeat(64) }] }],
    ['with a file of another origin', { sha256: 'a'.repeat(64), files: [{ path: '/orivon/app/x', url: 'https://other.test/x', sha256: 'a'.repeat(64) }] }],
    ['with a path twice', { sha256: 'a'.repeat(64), files: [{ path: '/orivon/app/x', url: '/x', sha256: 'a'.repeat(64) }, { path: '/orivon/app/x', url: '/y', sha256: 'a'.repeat(64) }] }]
  ])('throws at the call for an option %s', (_why, option) => {
    expect(() => spawn(PROGRAM, [], { inPage: option as never })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }) as Error)
  })

  it('refuses a shell', async () => {
    const { error } = await refused(start([], { shell: true }).child)
    expect(error).toMatchObject({ api: 'child_process.spawn options.shell' })
  })

  it('refuses a forked child or a worker, which is no page', async () => {
    vi.stubGlobal('WorkerGlobalScope', class { static [Symbol.hasInstance] (): boolean { return true } })
    const { error } = await refused(start().child)
    expect(error).toMatchObject({ api: 'child_process.spawn options.inPage' })
  })

  it('refuses the synchronous calls by name, and never ignores the option', () => {
    expect(() => spawnSync(PROGRAM, [], { inPage: inPage() } as never)).toThrow(expect.objectContaining({ api: 'child_process.spawnSync options.inPage' }) as Error)
    expect(() => execFileSync(PROGRAM, [], { inPage: inPage() } as never)).toThrow(expect.objectContaining({ api: 'child_process.execFileSync options.inPage' }) as Error)
  })
})
