// `spawn` with `inPage`: a program the site serves, run in the page (support/program-site.ts).

import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Duplex } from 'node:stream'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { type ChildProcess, execFileSync, spawn, spawnSync } from '../index.js'
import type { InPageOption } from '../in-page-option.js'
import { runnable } from '../../wasix/kernel/programs/prepare.js'
import { DATA, data, digests, extra, fetched, inPage, kernels, live, openPage, PROGRAM, program, removeSite, root, served, setUpSite, sha256, spawns } from './support/program-site.js'

vi.mock('../../worker/launch-wasix.js', async (original) => ({
  ...await original<typeof import('../../worker/launch-wasix.js')>(),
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

  it('has the folder it starts in made under the name a disk that takes two names for one leaves it', async () => {
    mkdirSync(join(root, 'cased/Work'), { recursive: true })
    vi.stubGlobal('navigator', { platform: 'Win32', locks: navigator.locks })
    await openPage()
    try {
      const { child, fd3 } = start([], { cwd: '/orivon/app/cased/work' })
      fd3.end('x')
      fd3.resume()
      child.on('error', () => {})
      await closed(child)
      expect(existsSync(join(root, 'cased/work\uf000'))).toBe(true)
    } finally {
      rmSync(join(root, 'cased'), { recursive: true, force: true })
    }
  })

  it('runs in another Worker where the script of its own fails just before it is listened to', async () => {
    const orivon = await openPage()
    mkdirSync(join(root, 'inner'), { recursive: true })
    kernels.length = 0
    let failed = false
    const mkdir: typeof orivon.fs.mkdir = async (...args) => {
      if (!failed) { failed = true; kernels[0]?.onerror?.({ message: 'the script failed' } as ErrorEvent) }
      await orivon.fs.mkdir(...args)
    }
    vi.stubGlobal('orivon', { ...orivon, fs: { ...orivon.fs, mkdir } })
    const { child, fd3 } = start([], { cwd: '/orivon/app/inner' })
    fd3.end('x')
    fd3.resume()
    expect(await closed(child)).toEqual([0, null])
    expect([failed, kernels.length]).toEqual([true, 2])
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

describe('a program named by the sums of its pieces', () => {
  const sumsOf = (bytes: Uint8Array, size: number): NonNullable<InPageOption['sums']> =>
    ({ length: bytes.length, size, sha256: Array.from({ length: Math.ceil(bytes.length / size) }, (_, at) => sha256(bytes.subarray(at * size, (at + 1) * size))) })

  it.each([['many pieces', 10_000], ['one', 1 << 30]])('runs where each of %s is the one that is named', async (_, size) => {
    const ready = runnable(served.get(PROGRAM) as Uint8Array)
    const path = `/summed-${String(size)}.wasm`
    served.set(path, ready)
    spawns.length = 0
    const { child, fd3 } = start([], { inPage: { ...inPage(undefined, ready), sums: sumsOf(ready, size) } }, path)
    const back = collect(fd3)
    const done = closed(child)
    fd3.end('summed')
    expect(await done).toEqual([0, null])
    expect(back().toString()).toBe('summed')
    expect(spawns.map((spawn) => spawn.program.kind === 'threaded' && spawn.program.prepared !== undefined)).toEqual([true])
  }, 60_000)

  it.each([
    ['a piece is another', (bytes: Uint8Array) => { const other = bytes.slice(); other[other.length - 1]! ^= 1; return other }],
    ['it is longer', (bytes: Uint8Array) => Buffer.concat([bytes, new Uint8Array(1)])],
    ['it is shorter', (bytes: Uint8Array) => bytes.subarray(0, -1)]
  ])('is refused, and never run, where %s', async (what, changed) => {
    const ready = runnable(served.get(PROGRAM) as Uint8Array)
    const path = `/${encodeURIComponent(what)}.wasm`
    served.set(path, changed(ready))
    spawns.length = 0
    const { child } = start([], { inPage: { ...inPage(undefined, ready), sums: sumsOf(ready, 10_000) } }, path)
    const [error] = await once(child, 'error') as [Error]
    expect(error.message).toContain('its SHA-256 differs')
    expect(spawns).toEqual([])
  }, 60_000)

  /** `ready`, not the bytes of any other test, so that nothing of it is kept yet. */
  const own = (mark: number): Uint8Array => runnable(new Uint8Array([...served.get(PROGRAM) as Uint8Array, 0, 2, 1, mark]))
  /** What `child` says it has read, once it is over. */
  const loadedBy = async (child: ChildProcess): Promise<number> => {
    let most = 0
    child.on('loading' as 'exit', (({ loaded }: { loaded: number }) => { most = loaded }) as never)
    await closed(child)
    return most
  }

  it.each([
    ['as it is', false, (bytes: Uint8Array) => bytes],
    ['as a gzip copy', true, (bytes: Uint8Array) => gzipSync(bytes)],
    ['as a gzip copy that the browser has unpacked by then', true, (bytes: Uint8Array) => bytes]
  ])('says how much of it has come, served %s', async (how, packed, answer) => {
    const ready = own(how.length)
    const path = `/loading-${String(how.length)}.wasm`
    served.set(packed ? `${path}.gz` : path, answer(ready))
    const { child, fd3 } = start([], { inPage: { ...inPage(undefined, ready), sums: sumsOf(ready, 10_000), ...(packed ? { gzip: `${path}.gz`, gzipOnly: true } : {}) } }, path)
    fd3.end('x')
    fd3.resume()
    // The file beside it is held since an earlier start.
    expect(await loadedBy(child)).toBe(ready.length)
    expect(child.exitCode).toBe(0)
  }, 60_000)

  it.each([
    ['of another program', (ready: Uint8Array) => gzipSync(own(ready.at(-1) as number + 1))],
    ['of its copy', (ready: Uint8Array) => gzipSync(gzipSync(ready))]
  ])('is refused, and never run, where the copy is one %s', async (what, copy) => {
    const ready = own(40)
    const path = `/${encodeURIComponent(what)}.wasm`
    served.set(`${path}.gz`, copy(ready))
    spawns.length = 0
    const { child } = start([], { inPage: { ...inPage(undefined, ready), sums: sumsOf(ready, 10_000), gzip: `${path}.gz`, gzipOnly: true } }, path)
    const [error] = await once(child, 'error') as [Error]
    expect(error.message).toContain('its SHA-256 differs')
    expect(spawns).toEqual([])
  }, 60_000)

  it('is what its sums say, and no start that names it by its hash is given it', async () => {
    const [ready, other] = [own(50), own(51)]
    served.set('/two.wasm', other)
    spawns.length = 0
    // The file is named by the hash of the program too, which these bytes do not have.
    served.set('/files/same', ready)
    const files = [{ path: DATA, url: '/files/tool.data', sha256: sha256(data) }, { path: '/orivon/app/again', url: '/files/same', sha256: sha256(ready) }]
    const { child, fd3 } = start([], { inPage: { ...inPage(files, ready), sums: sumsOf(other, 10_000) } }, '/two.wasm')
    fd3.end('x')
    fd3.resume()
    expect(await closed(child)).toEqual([0, null])
    expect(spawns.flatMap(({ files: given }) => given ?? []).map(({ path, bytes }) => [path, sha256(bytes)])).toEqual([['tool.data', sha256(data)], ['again', sha256(ready)]])
    const { error } = await refused(start([], { inPage: inPage(undefined, ready) }, '/two.wasm').child)
    expect(error.message).toContain('its SHA-256 differs')
    expect(spawns).toHaveLength(1)
  }, 60_000)

  it('is checked by the page where its Worker cannot', async () => {
    const ready = own(60)
    served.set('/unmade.wasm', ready)
    digests.fail = true
    try {
      const { child, fd3 } = start([], { inPage: { ...inPage(undefined, ready), sums: sumsOf(ready, 10_000) } }, '/unmade.wasm')
      fd3.end('x')
      fd3.resume()
      expect(await closed(child)).toEqual([0, null])
    } finally { digests.fail = false }
  }, 60_000)

  it('starts after a start that failed while it was still read', async () => {
    const ready = own(70)
    const read = globalThis.fetch
    let go = (): void => {}
    const gone = new Promise<void>((resolve) => { go = resolve })
    vi.stubGlobal('fetch', async (url: string) => {
      if (!url.endsWith('/slow.wasm')) return await read(url)
      return new Response(new ReadableStream({
        start: (to) => { to.enqueue(ready.slice(0, 20_000)) },
        pull: async (to) => { await gone; to.enqueue(ready.slice(20_000)); to.close() }
      }), { headers: { 'content-type': 'application/wasm' } })
    })
    const sums = sumsOf(ready, 10_000)
    const first = await refused(start([], { inPage: { ...inPage([{ path: DATA, url: '/files/none', sha256: sha256(data) }], ready), sums } }, '/slow.wasm').child)
    expect(first.error.message).toContain('the site answered 404')
    const { child, fd3 } = start([], { inPage: { ...inPage(undefined, ready), sums } }, '/slow.wasm')
    const done = closed(child)
    fd3.end('x')
    fd3.resume()
    go()
    expect(await done).toEqual([0, null])
  }, 20_000)

  it('is refused at the call where the list has not one for each piece', () => {
    const sums = { length: 100, size: 10, sha256: [sha256(data)] }
    expect(() => spawn(PROGRAM, [], { inPage: { ...inPage(), sums } as never })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }) as Error)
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
