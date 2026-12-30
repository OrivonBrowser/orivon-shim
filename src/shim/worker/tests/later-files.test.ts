// The files fetched as they are opened: checked before a byte is given, a read fetching only its piece, a failure said
// once and tried again, and the bytes of closed files dropped past what is kept.

import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LaterFiles } from '../later-files.js'
import type { LaterFile } from '../protocol.js'

const sum = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const bytes = (length: number, from = 0): Uint8Array => Uint8Array.from({ length }, (_, at) => (at + from) % 251)

const site = new Map<string, Uint8Array>()
const asked: Array<{ url: string, cache: string | undefined, priority?: string }> = []
let broken = 0

const server = vi.fn(async (url: string | URL | Request, init?: RequestInit & { priority?: string }) => {
  asked.push({ url: String(url), cache: init?.cache, ...(init?.priority === undefined ? {} : { priority: init.priority }) })
  if (broken > 0) { broken--; return new Response('', { status: 503 }) }
  const found = site.get(String(url))
  return found === undefined ? new Response('', { status: 404 }) : new Response(found.slice())
}) as unknown as typeof fetch

function file (path: string, content: Uint8Array, piece?: number): LaterFile {
  if (piece === undefined) {
    site.set(path, content)
    return { path, url: path, sha256: sum(content), size: content.length }
  }
  const parts = []
  for (let at = 0; at < content.length; at += piece) {
    const part = content.slice(at, at + piece)
    site.set(`${path}.${at}`, part)
    parts.push({ url: `${path}.${at}`, sha256: sum(part) })
  }
  return { path, sha256: sum(content), size: content.length, pieces: { size: piece, parts } }
}

afterEach(() => { site.clear(); asked.length = 0; broken = 0; vi.restoreAllMocks() })

describe('a file fetched as it is opened', () => {
  it('asks the cache first, once for any number of reads', async () => {
    const files = new LaterFiles({ fetch: server })
    const a = file('a', bytes(1000))
    files.opened(a)
    expect(await files.read(a, 10, 4)).toEqual(bytes(4, 10))
    expect(await files.read(a, 998, 10)).toEqual(bytes(2, 998))
    expect(await files.read(a, 1000, 10)).toEqual(new Uint8Array())
    expect(asked).toEqual([{ url: 'a', cache: 'force-cache' }])
  })

  it('is what a gzip copy holds, its pieces too, and what a server has unpacked is taken as it is', async () => {
    const files = new LaterFiles({ fetch: server })
    const big = { ...file('big', bytes(100), 40), gzip: true as const }
    for (const url of ['big.0', 'big.40']) site.set(url, gzipSync(site.get(url) as Uint8Array))
    expect(await files.read(big, 35, 60)).toEqual(bytes(60, 35))
    const broken = { ...file('cut', bytes(1000)), gzip: true as const }
    site.set('cut', gzipSync(bytes(1000)).subarray(0, 30))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(files.read(broken, 0, 1)).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('fetches only the pieces a read meets', async () => {
    const files = new LaterFiles({ fetch: server })
    const big = file('big', bytes(100), 40)
    files.opened(big)
    expect(asked).toEqual([])
    expect(await files.read(big, 85, 5)).toEqual(bytes(5, 85))
    expect(asked.map((each) => each.url)).toEqual(['big.80'])
    expect(await files.read(big, 35, 10)).toEqual(bytes(10, 35))
    expect(asked.map((each) => each.url)).toEqual(['big.80', 'big.0', 'big.40'])
  })

  it('gives no byte of another file, asks the server again, and tries again at the next read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const files = new LaterFiles({ fetch: server })
    const a = file('a', bytes(10))
    site.set('a', bytes(10, 1))
    await expect(files.read(a, 0, 4)).rejects.toMatchObject({ code: 'unavailable' })
    expect(asked.map((each) => each.cache)).toEqual(['force-cache', 'reload'])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toContain('a is not the file')
    site.set('a', bytes(10))
    expect(await files.read(a, 0, 4)).toEqual(bytes(4))
  })

  it('takes the server\'s answer where the kept one was wrong', async () => {
    const files = new LaterFiles({ fetch: server })
    const a = file('a', bytes(10))
    broken = 1
    expect(await files.read(a, 0, 10)).toEqual(bytes(10))
  })

  it('gives up on one that stops coming', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stuck = (async (_: unknown, init?: RequestInit) => await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => { reject(new Error('aborted')) })
    })) as typeof fetch
    const files = new LaterFiles({ fetch: stuck, stall: 20 })
    await expect(files.read(file('a', bytes(4)), 0, 4)).rejects.toThrow('stopped coming')
  })

  it('drops what is closed past what is kept, and not what is open', async () => {
    const files = new LaterFiles({ fetch: server, kept: 150 })
    const [a, b, c] = ['a', 'b', 'c'].map((name, at) => file(name, bytes(100, at))) as [LaterFile, LaterFile, LaterFile]
    for (const each of [a, b]) { files.opened(each); await files.read(each, 0, 1) }
    files.closed(a)
    files.opened(c)
    await files.read(c, 0, 1)
    asked.length = 0
    await files.read(b, 0, 1)
    await files.read(c, 0, 1)
    expect(asked).toEqual([])
    await files.read(a, 0, 1)
    expect(asked.map((each) => each.url)).toEqual(['a'])
  })

  it('fetches ahead what the list names, at a low priority, and the program finds it there', async () => {
    const files = new LaterFiles({ fetch: server })
    const a = file('a', bytes(10))
    const big = file('big', bytes(100), 40)
    await files.ahead([a, big], ['a', 'big#2', 'gone', 'big#9'])
    expect(asked.map((each) => each.url).sort()).toEqual(['a', 'big.80'])
    expect(asked.every((each) => each.priority === 'low')).toBe(true)
    asked.length = 0
    await files.read(big, 90, 4)
    await files.read(a, 0, 4)
    expect(asked).toEqual([])
  })

  it('writes a line for each file first read where asked to', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const files = new LaterFiles({ fetch: server, log: true })
    const a = file('a', bytes(10))
    const big = file('big', bytes(100), 40)
    await files.read(big, 41, 2)
    await files.read(a, 0, 1)
    await files.read(a, 1, 1)
    expect(log.mock.calls.map((call) => call[0])).toEqual(['orivon-file-opened big#1', 'orivon-file-opened a'])
  })
})

describe('files in a pack', () => {
  const within = (path: string, pack: LaterFile, offset: number, size: number): LaterFile => ({ path, sha256: 'x', size, in: { pack, offset } })

  it('fetches the pack once for its files and gives views of it, not copies', async () => {
    const files = new LaterFiles({ fetch: server })
    const pack = file('pack', bytes(1000))
    const a = within('a', pack, 100, 50)
    const b = within('b', pack, 150, 50)
    files.opened(a)
    files.opened(b)
    const [first, second] = [await files.read(a, 0, 100), await files.read(b, 10, 4)]
    expect(first).toEqual(bytes(50, 100))
    expect(second).toEqual(bytes(4, 160))
    expect(first.buffer).toBe(second.buffer)
    expect(await files.read(a, 50, 4)).toEqual(new Uint8Array())
    expect(asked.map((each) => each.url)).toEqual(['pack'])
  })

  it('fetches only the pieces of a pack that hold the file, and joins what crosses two', async () => {
    const files = new LaterFiles({ fetch: server })
    const pack = file('p', bytes(100), 40)
    expect(await files.read(within('a', pack, 45, 10), 0, 10)).toEqual(bytes(10, 45))
    expect(asked.map((each) => each.url)).toEqual(['p.40'])
    expect(await files.read(within('b', pack, 30, 20), 0, 20)).toEqual(bytes(20, 30))
    expect(asked.map((each) => each.url)).toEqual(['p.40', 'p.0'])
  })

  it('gives no byte of a pack that is not the one listed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const files = new LaterFiles({ fetch: server })
    const pack = file('pack', bytes(100))
    site.set('pack', bytes(100, 1))
    await expect(files.read(within('a', pack, 0, 10), 0, 10)).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('brings the pack once for any number of its files listed ahead, or the pack itself', async () => {
    const files = new LaterFiles({ fetch: server })
    const pack = file('pack', bytes(100))
    const big = file('big', bytes(100), 40)
    const members = [within('a', pack, 0, 10), within('b', pack, 10, 10), within('c', big, 50, 40)]
    await files.ahead([...members, pack, big], ['a', 'b', 'pack', 'c'])
    expect(asked.map((each) => each.url).sort()).toEqual(['big.40', 'big.80', 'pack'])
    asked.length = 0
    expect(await files.read(members[1] as LaterFile, 0, 10)).toEqual(bytes(10, 10))
    expect(asked).toEqual([])
  })

  it('logs the file that was read, not the pack', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const files = new LaterFiles({ fetch: server, log: true })
    await files.read(within('a', file('pack', bytes(10)), 0, 4), 0, 4)
    expect(log.mock.calls.map((call) => call[0])).toEqual(['orivon-file-opened a'])
  })

  it('drops a pack that no file is open in, and keeps one that has one', async () => {
    const files = new LaterFiles({ fetch: server, kept: 150 })
    const [p, q, r] = ['p', 'q', 'r'].map((name, at) => file(name, bytes(100, at))) as [LaterFile, LaterFile, LaterFile]
    const [a, b, c] = [within('a', p, 0, 10), within('b', q, 0, 10), within('c', r, 0, 10)]
    for (const each of [a, b]) { files.opened(each); await files.read(each, 0, 1) }
    files.closed(a)
    files.opened(c)
    await files.read(c, 0, 1)
    asked.length = 0
    await files.read(b, 0, 1)
    await files.read(a, 0, 1)
    expect(asked.map((each) => each.url)).toEqual(['p'])
  })
})
