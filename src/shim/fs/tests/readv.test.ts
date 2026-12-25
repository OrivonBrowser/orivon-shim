// `fs.readv` and `fs.readvSync` against a real directory (tests/support/real-disk-fs.ts). One read, as long as the views
// together, goes through the path `fs.read` and `fs.readSync` take, and the bytes are split back into the views. Every
// case runs on Node's own `fs` beside the shim, on a file with the same content, and the two have to agree: the
// number of bytes, the bytes in each view, where the descriptor's cursor stands, and the word of each error.

import * as nodeFs from 'node:fs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { capturing, expectUncaught } from '../../tests/support/uncaught-capture.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')

const CONTENT = '0123456789'
let disk: RealDiskFs | undefined
let beside: string | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
  if (beside !== undefined) rmSync(beside, { recursive: true, force: true })
  beside = undefined
})

/** The shim's fs over a fresh directory holding `r.txt`, and Node's own over a real file with the same content. */
async function load (withTwin = true): Promise<{ fs: Fs, disk: RealDiskFs, real: string }> {
  const made = await createRealDiskFs()
  disk = made
  ;(globalThis as GlobalWithOrivon).orivon = (withTwin ? { ...made.orivon, [SYNCHRONOUS]: { fs: made.syncFs } } : made.orivon) as Orivon
  await made.orivon.fs.writeFile('r.txt', new TextEncoder().encode(CONTENT))
  beside = mkdtempSync(join(tmpdir(), 'readv-beside-'))
  const real = join(beside, 'r.txt')
  writeFileSync(real, CONTENT)
  return { fs: await import('../fs.js'), disk: made, real }
}

/** What a call answers: its value, or the code, the syscall and the message of what it threw. */
function outcome (call: () => unknown): unknown {
  try {
    return { value: call() }
  } catch (error) {
    const { code, syscall, message } = error as { code?: string, syscall?: string, message: string }
    return { threw: { code, syscall, message } }
  }
}

const text = (view: ArrayBufferView): string => new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)).replaceAll('\0', '.')
const filled = (length: number, byte: number): Uint8Array => new Uint8Array(length).fill(byte)

interface Api {
  readvSync: (fd: number, buffers: readonly ArrayBufferView[], position?: number | null) => number
  openSync: (path: string, flags: string) => number
  closeSync: (fd: number) => void
}

/** `fs.readvSync` cases, each one as a function of the module and a descriptor open on `r.txt` for reading. */
const SYNC_CASES: ReadonlyArray<[string, (api: Api, fd: number) => unknown]> = [
  ['two views at a position', (api, fd) => { const a = filled(3, 46); const b = filled(2, 46); return [api.readvSync(fd, [a, b], 2), text(a), text(b)] }],
  ['views as long as the file, in order', (api, fd) => { const a = filled(4, 46); const b = filled(6, 46); return [api.readvSync(fd, [a, b], 0), text(a), text(b)] }],
  ['a read that stops short leaves the rest of the views as they were', (api, fd) => { const a = filled(8, 120); const b = filled(4, 121); return [api.readvSync(fd, [a, b], 6), text(a), text(b)] }],
  ['a read past the end', (api, fd) => { const a = filled(4, 46); return [api.readvSync(fd, [a], 50), text(a)] }],
  ['a view with no bytes', (api, fd) => api.readvSync(fd, [filled(0, 0)])],
  ['a list holding only empty views, then a view', (api, fd) => { const a = filled(2, 46); return [api.readvSync(fd, [filled(0, 0), a, filled(0, 0)], 4), text(a)] }],
  ['the cursor with no position, moving as it reads', (api, fd) => { const a = filled(3, 46); const b = filled(3, 46); return [api.readvSync(fd, [a]), text(a), api.readvSync(fd, [b]), text(b)] }],
  ['the cursor with a null position', (api, fd) => { const a = filled(3, 46); return [api.readvSync(fd, [a], null), api.readvSync(fd, [a], null), text(a)] }],
  ['an explicit position leaves the cursor where it was', (api, fd) => { const a = filled(2, 46); const b = filled(2, 46); const c = filled(2, 46); return [api.readvSync(fd, [a]), api.readvSync(fd, [b], 6), api.readvSync(fd, [c]), text(a), text(b), text(c)] }],
  ['a position of 0 is a position', (api, fd) => { const a = filled(2, 46); return [api.readvSync(fd, [a]), api.readvSync(fd, [a], 0), text(a)] }],
  ['a position that is a fraction', (api, fd) => { const a = filled(2, 46); return [api.readvSync(fd, [a], 1.5), text(a)] }],
  ['a position that is a string', (api, fd) => { const a = filled(2, 46); return [api.readvSync(fd, [a], '4' as unknown as number), text(a)] }],
  ['a position that is a bigint', (api, fd) => { const a = filled(2, 46); return [api.readvSync(fd, [a], 4n as unknown as number), text(a)] }],
  ['a position that is negative', (api, fd) => { const a = filled(2, 46); return [api.readvSync(fd, [a], -1), text(a)] }],
  ['a position beyond the safe integers', (api, fd) => { const a = filled(2, 46); return [api.readvSync(fd, [a], 2 ** 60), text(a)] }],
  ['a position that is NaN', (api, fd) => { const a = filled(2, 46); return [api.readvSync(fd, [a], Number.NaN), text(a)] }],
  ['a DataView with an offset and a typed array, by bytes', (api, fd) => {
    const raw = filled(6, 46)
    const wide = new Uint16Array(1)
    const n = api.readvSync(fd, [new DataView(raw.buffer, 1, 3), wide], 0)
    return [n, text(raw), [...new Uint8Array(wide.buffer)]]
  }],
  ['two views over one buffer', (api, fd) => { const raw = filled(6, 46); return [api.readvSync(fd, [raw.subarray(0, 2), raw.subarray(4, 6)], 3), text(raw)] }],
  ['an empty list', (api, fd) => api.readvSync(fd, [])],
  ['an unknown descriptor', (api) => api.readvSync(999, [filled(1, 0)])],
  ['an empty list on an unknown descriptor', (api) => api.readvSync(999, [])],
  ['a descriptor that is not a number', (api) => api.readvSync('x' as unknown as number, [filled(1, 0)])],
  ['a negative descriptor', (api) => api.readvSync(-1, [filled(1, 0)])],
  ['a list that is not a list', (api, fd) => api.readvSync(fd, 5 as unknown as ArrayBufferView[])],
  ['a list holding a string', (api, fd) => api.readvSync(fd, ['x' as unknown as ArrayBufferView])],
  ['a list holding an ArrayBuffer, which is not a view', (api, fd) => api.readvSync(fd, [new ArrayBuffer(2) as unknown as ArrayBufferView])]
]

describe('fs.readvSync, in a Worker\'s synchronous channel, beside Node\'s', () => {
  for (const [label, run] of SYNC_CASES) {
    it(label, async () => {
      const { fs, real } = await load()
      const answerOf = (api: Api, path: string): unknown => {
        const fd = api.openSync(path, 'r')
        try { return outcome(() => run(api, fd)) } finally { api.closeSync(fd) }
      }
      expect(answerOf(fs as unknown as Api, 'r.txt')).toEqual(answerOf(nodeFs as unknown as Api, real))
    })
  }

  it('refuses a descriptor open for writing only, as Node does', async () => {
    const { fs, real } = await load()
    const answerOf = (api: Api, path: string): unknown => {
      const fd = api.openSync(path, 'w')
      try { return outcome(() => api.readvSync(fd, [filled(1, 0)])) } finally { api.closeSync(fd) }
    }
    const ours = answerOf(fs as unknown as Api, 'writeonly.txt')
    expect(ours).toEqual({ threw: { code: 'EBADF', syscall: 'read', message: 'EBADF: bad file descriptor, read' } })
    expect(ours).toEqual(answerOf(nodeFs as unknown as Api, join(real, '..', 'writeonly.txt')))
  })

  it('reads what fs.writeSync wrote, through the same descriptor', async () => {
    const { fs } = await load()
    const fd = fs.openSync('both.txt', 'w+')
    fs.writeSync(fd, new TextEncoder().encode('hello world'))
    const a = filled(5, 46)
    const b = filled(6, 46)
    expect(fs.readvSync(fd, [a, b], 0)).toBe(11)
    expect([text(a), text(b)]).toEqual(['hello', ' world'])
    fs.closeSync(fd)
  })

  it('has the length and name Node\'s has', async () => {
    const { fs } = await load()
    expect([fs.readvSync.length, fs.readvSync.name]).toEqual([nodeFs.readvSync.length, nodeFs.readvSync.name])
    expect((fs.default as unknown as { readvSync: unknown }).readvSync).toBe(fs.readvSync)
  })

  it('refuses where readSync refuses: with no channel there is no descriptor, so it is EBADF', async () => {
    const { fs } = await load(false)
    expect(() => fs.openSync('r.txt', 'r')).toThrow(expect.objectContaining({ code: 'ERR_ORIVON_FS_SYNC_UNSUPPORTED' }))
    expect(() => fs.readvSync(4, [filled(1, 0)])).toThrow(expect.objectContaining({ code: 'EBADF', syscall: 'read' }))
    expect(() => fs.readSync(4, filled(1, 0), 0, 1, null)).toThrow(expect.objectContaining({ code: 'EBADF', syscall: 'read' }))
  })

  it('reads through a descriptor that fs.open made, as readSync does', async () => {
    const { fs } = await load()
    const asynchronous = await new Promise<number>((resolve, reject) => { fs.open('r.txt', 'r', (error, fd) => { if (error !== null) reject(error); else resolve(fd as number) }) })
    const view = filled(1, 0)
    expect(fs.readvSync(asynchronous, [view])).toBe(1)
    expect(fs.readSync(asynchronous, view, 0, 1, null)).toBe(1)
    fs.closeSync(asynchronous)
  })
})

interface ReadvAnswer { error: [string | undefined, string | undefined, string] | null, bytesRead: number, same: boolean, texts: string[] }

interface CallbackApi {
  readv: (...args: unknown[]) => void
  open: (path: string, flags: string, callback: (error: Error | null, fd: number) => void) => void
  close: (fd: number, callback: (error: Error | null) => void) => void
}

async function openFd (api: CallbackApi, path: string, flags: string): Promise<number> {
  return await new Promise((resolve, reject) => { api.open(path, flags, (error, fd) => { if (error !== null) reject(error); else resolve(fd) }) })
}

async function closeFd (api: CallbackApi, fd: number): Promise<void> {
  await new Promise<void>((resolve, reject) => { api.close(fd, (error) => { if (error !== null) reject(error); else resolve() }) })
}

/** One `readv` call as what its callback was told. */
async function readvOf (api: CallbackApi, fd: number, buffers: ArrayBufferView[], ...position: unknown[]): Promise<ReadvAnswer> {
  return await new Promise((resolve) => {
    const done = (error: (Error & { code?: string, syscall?: string }) | null, bytesRead: number, list: ArrayBufferView[]): void => {
      resolve({ error: error === null ? null : [error.code, error.syscall, error.message], bytesRead, same: list === buffers, texts: list.map(text) })
    }
    ;(api.readv as unknown as (...args: unknown[]) => void)(fd, buffers, ...position, done)
  })
}

const ASYNC_CASES: ReadonlyArray<[string, (api: CallbackApi, fd: number) => Promise<unknown>]> = [
  ['two views at a position', async (api, fd) => await readvOf(api, fd, [filled(3, 46), filled(2, 46)], 2)],
  ['views as long as the file', async (api, fd) => await readvOf(api, fd, [filled(4, 46), filled(6, 46)], 0)],
  ['a read that stops short', async (api, fd) => await readvOf(api, fd, [filled(8, 120), filled(4, 121)], 6)],
  ['a read past the end', async (api, fd) => await readvOf(api, fd, [filled(4, 46)], 50)],
  ['the cursor with no position, moving as it reads', async (api, fd) => [await readvOf(api, fd, [filled(3, 46)]), await readvOf(api, fd, [filled(3, 46)])]],
  ['the cursor with a null position', async (api, fd) => [await readvOf(api, fd, [filled(3, 46)], null), await readvOf(api, fd, [filled(3, 46)], null)]],
  ['an explicit position leaves the cursor where it was', async (api, fd) => [await readvOf(api, fd, [filled(2, 46)]), await readvOf(api, fd, [filled(2, 46)], 6), await readvOf(api, fd, [filled(2, 46)])]],
  ['a position that is not an integer', async (api, fd) => [await readvOf(api, fd, [filled(2, 46)], 1.5), await readvOf(api, fd, [filled(2, 46)], '4')]],
  ['a position beyond the safe integers', async (api, fd) => await readvOf(api, fd, [filled(2, 46)], 2 ** 60)],
  ['a DataView and a typed array, by bytes', async (api, fd) => await readvOf(api, fd, [new DataView(filled(6, 46).buffer, 1, 3), new Uint16Array(1)], 0)],
  ['an empty list', async (api, fd) => await readvOf(api, fd, [])],
  ['an unknown descriptor', async (api) => await readvOf(api, 999, [filled(1, 0)])],
  ['an empty list on an unknown descriptor', async (api) => await readvOf(api, 999, [])]
]

describe('fs.readv, beside Node\'s', () => {
  for (const [label, run] of ASYNC_CASES) {
    it(label, async () => {
      const { fs, real } = await load()
      const answerOf = async (api: CallbackApi, path: string): Promise<unknown> => {
        const fd = await openFd(api, path, 'r')
        try { return await run(api, fd) } finally { await closeFd(api, fd) }
      }
      expect(await answerOf(fs as unknown as CallbackApi, 'r.txt')).toEqual(await answerOf(nodeFs as unknown as CallbackApi, real))
    })
  }

  it('refuses a descriptor open for writing only with EBADF naming read, 0 bytes and the same array', async () => {
    const { fs } = await load()
    const fd = await openFd(fs as unknown as CallbackApi, 'writeonly.txt', 'w')
    const answer = await readvOf(fs as unknown as CallbackApi, fd, [filled(1, 0)])
    expect(answer).toEqual({ error: ['EBADF', 'read', 'EBADF: bad file descriptor, read'], bytesRead: 0, same: true, texts: ['.'] })
    await closeFd(fs as unknown as CallbackApi, fd)
  })

  it('is asynchronous: the callback is not called before readv returns', async () => {
    const { fs } = await load()
    const fd = await openFd(fs as unknown as CallbackApi, 'r.txt', 'r')
    const early = await new Promise<boolean>((resolve) => {
      let returned = false
      fs.readv(fd, [filled(2, 0)], () => { resolve(!returned) })
      returned = true
    })
    expect(early).toBe(false)
    await closeFd(fs as unknown as CallbackApi, fd)
  })

  it('refuses what Node refuses before it does anything, in Node\'s words', async () => {
    const { fs } = await load()
    const fd = await openFd(fs as unknown as CallbackApi, 'r.txt', 'r')
    const done = (): void => {}
    const calls: unknown[][] = [
      [fd, 5, done], [fd, ['x'], done], [fd, [filled(1, 0)]], [fd, [filled(1, 0)], 0, 'x'], [fd, [filled(1, 0)], 0, 5],
      ['x', [filled(1, 0)], done], [-1, [filled(1, 0)], done], [1.5, [filled(1, 0)], done], [2 ** 31, [filled(1, 0)], done]
    ]
    for (const args of calls) {
      const ours = outcome(() => (fs.readv as unknown as (...a: unknown[]) => void)(...args))
      const theirs = outcome(() => (nodeFs.readv as unknown as (...a: unknown[]) => void)(...args))
      expect(ours, JSON.stringify(args.map(String))).toEqual(theirs)
      expect((ours as { threw?: unknown }).threw).toBeDefined()
    }
    await closeFd(fs as unknown as CallbackApi, fd)
  })

  it('has the length and name Node\'s has, and is the default export\'s', async () => {
    const { fs } = await load()
    expect([fs.readv.length, fs.readv.name]).toEqual([nodeFs.readv.length, nodeFs.readv.name])
    expect((fs.default as unknown as { readv: unknown }).readv).toBe(fs.readv)
  })

  it('reads what fs.write wrote, through the same descriptor, and a throw of its callback is the uncaught exception', async () => {
    const { fs } = await load()
    const fd = await openFd(fs as unknown as CallbackApi, 'both.txt', 'w+')
    await new Promise<void>((resolve, reject) => { fs.write(fd, new TextEncoder().encode('hello world'), (error) => { if (error !== null) reject(error); else resolve() }) })
    const first = filled(5, 46)
    const second = filled(6, 46)
    const answer = await readvOf(fs as unknown as CallbackApi, fd, [first, second], 0)
    expect(answer).toMatchObject({ error: null, bytesRead: 11, texts: ['hello', ' world'] })
    let calls = 0
    // The read is a real one and takes the time it takes: the capture is settled once its callback has run.
    const capture = await capturing(async () => {
      await new Promise<void>((resolve) => { fs.readv(fd, [filled(1, 0)], 0, () => { calls++; resolve(); throw new Error('callback threw') }) })
    })
    expect(calls).toBe(1)
    expectUncaught(capture, ['callback threw'])
    await closeFd(fs as unknown as CallbackApi, fd)
  })
})
