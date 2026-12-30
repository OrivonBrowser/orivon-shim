// A program of `inPage` whose files carry their size: listed and `stat`ed before any is read, fetched when opened, a bad
// one EIO (../../wasix/tests/fixtures/later-files.c).

import { once } from 'node:events'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { fixture } from '../../wasix/tests/support/fixture.js'
import { type ChildProcess, spawn } from '../index.js'
import type { InPageFile, InPagePack } from '../in-page-files.js'
import { fetched, inPage, openPage, removeSite, served, setUpSite, sha256, spawns } from './support/program-site.js'

vi.mock('../../worker/launch-wasix.js', async (original) => ({
  ...await original<typeof import('../../worker/launch-wasix.js')>(),
  loadChildRuntime: () => undefined,
  createChildWorker: (await import('./support/program-site.js')).newKernel
}))

const text8 = new TextEncoder()
const small = text8.encode('a small file of the site')
const big = Uint8Array.from({ length: 3_000_000 }, (_, at) => 97 + (at % 26))
const run = text8.encode('#!/bin/sh\n')
const PIECE = 1 << 20

function entry (path: string, bytes: Uint8Array, more: Partial<InPageFile> = {}): InPageFile {
  served.set(`/data/${sha256(bytes)}`, bytes)
  return { path: `${VIRTUAL_ROOT}/later/${path}`, url: `/data/${sha256(bytes)}`, sha256: sha256(bytes), size: bytes.length, mtime: 1_600_000_000_000, ...more }
}

function pieced (path: string, bytes: Uint8Array): InPageFile {
  const parts = []
  for (let at = 0; at < bytes.length; at += PIECE) {
    const part = bytes.slice(at, at + PIECE)
    served.set(`/data/${sha256(part)}`, part)
    parts.push({ url: `/data/${sha256(part)}`, sha256: sha256(part) })
  }
  const { url: _, ...file } = entry(path, bytes)
  served.delete(`/data/${sha256(bytes)}`)
  return { ...file, pieces: { size: PIECE, parts } }
}

beforeAll(async () => {
  await setUpSite()
  served.set('/later.wasm', fixture('later-files'))
}, 60_000)
beforeEach(async () => { await openPage() })
afterAll(() => {
  vi.unstubAllGlobals()
  removeSite()
})

async function text (stream: NodeJS.ReadableStream | null): Promise<string> {
  let out = ''
  for await (const chunk of stream as AsyncIterable<Buffer>) out += chunk.toString()
  return out
}

/** The files as one pack holds them, one after the other. */
function packed (files: Array<[string, Uint8Array, Partial<InPageFile>?]>): { packs: InPagePack[], files: InPageFile[] } {
  const all = new Uint8Array(files.reduce((sum, [, bytes]) => sum + bytes.length, 0))
  const pack: InPagePack = { path: `${VIRTUAL_ROOT}/.packs/0`, url: '', sha256: '', size: all.length }
  let offset = 0
  const members = files.map(([path, bytes, more]): InPageFile => {
    all.set(bytes, offset)
    const at = offset
    offset += bytes.length
    return { path: `${VIRTUAL_ROOT}/later/${path}`, sha256: sha256(bytes), size: bytes.length, mtime: 1_600_000_000_000, in: { pack: pack.path, offset: at }, ...more }
  })
  served.set(`/data/${sha256(all)}`, all)
  return { packs: [{ ...pack, url: `/data/${sha256(all)}`, sha256: sha256(all) }], files: members }
}

describe('files fetched when a program opens them', () => {
  it('are there from the start and read as they are', async () => {
    const files = [
      entry('small', small), pieced('big', big), entry('sub/run', run, { executable: true }),
      // Served as something else: the sum differs.
      { ...entry('bad', text8.encode('good')), url: '/data/wrong' }
    ]
    served.set('/data/wrong', text8.encode('evil'))
    const child: ChildProcess = spawn('/later.wasm', [`${VIRTUAL_ROOT}/later`], { argv0: 'later', env: {}, inPage: inPage(files, served.get('/later.wasm') as Uint8Array) })
    const closed = once(child, 'close')
    const [out, err] = await Promise.all([text(child.stdout), text(child.stderr)])
    expect(err).toBe('')
    // The lines the same program prints on Linux over the same files, but for what is so by design here: a folder of the
    // site's has the one time of shipped files, its files take no write, and the one served wrong is EIO.
    expect(out.split('\n')).toEqual([
      '.: bad big small sub',
      'sub: run',
      'stat small: file 24 mtime 1600000000 mode 644',
      'stat big: file 3000000 mtime 1600000000 mode 644',
      'stat sub: folder 0 mtime 315532800 mode 0',
      'stat sub/run: file 10 mtime 1600000000 mode 755',
      'stat none: No such file or directory',
      'write: Permission denied',
      'read small at 0: a small fi (10)',
      'read small at 4: all f (5)',
      'map small: a small file of the ',
      `read big at 999996: ${new TextDecoder().decode(big.slice(999996, 1000004))} (8)`,
      `read big at 2999990: ${new TextDecoder().decode(big.slice(2999990))} (10)`,
      'read bad at 0: EIO',
      'read bad at 0: EIO',
      'read sub/run at 0: #!/bin/sh (9)',
      ''
    ])
    expect(await closed).toEqual([0, null])
    // The page asked for the program alone; the files were the kernel's to fetch.
    expect(fetched.filter((path) => path.startsWith('/data/'))).toEqual([])
    expect(spawns.at(-1)?.later?.map((file) => file.path)).toContain('later/big')
  }, 60_000)

  it('are read from a pack as from files of their own, the pack fetched by the kernel once', async () => {
    const { packs, files } = packed([['small', small], ['big', big], ['sub/run', run, { executable: true }], ['bad', text8.encode('good')]])
    const child: ChildProcess = spawn('/later.wasm', [`${VIRTUAL_ROOT}/later`], { argv0: 'later', env: {}, inPage: { ...inPage(files, served.get('/later.wasm') as Uint8Array), packs, ahead: [(packs[0] as InPagePack).path] } })
    const closed = once(child, 'close')
    const [out, err] = await Promise.all([text(child.stdout), text(child.stderr)])
    expect(err).toBe('')
    expect(out.split('\n')).toContain('stat big: file 3000000 mtime 1600000000 mode 644')
    expect(out.split('\n')).toContain('map small: a small file of the ')
    expect(out.split('\n')).toContain(`read big at 999996: ${new TextDecoder().decode(big.slice(999996, 1000004))} (8)`)
    expect(out.split('\n')).toContain('read sub/run at 0: #!/bin/sh (9)')
    expect(out.split('\n')).toContain('.: bad big small sub')
    expect(await closed).toEqual([0, null])
    expect(fetched.filter((path) => path.startsWith('/data/'))).toEqual([])
    expect(spawns.at(-1)?.packs?.map((pack) => pack.path)).toEqual(['.packs/0'])
  }, 60_000)

  it('are refused at the call where a pack or a place in one is wrong', () => {
    const { packs, files } = packed([['a', small]])
    const file = files[0] as InPageFile
    const start = (of: unknown, among: unknown = packs): (() => void) => () => { spawn('/later.wasm', [], { inPage: { ...inPage([of as InPageFile], served.get('/later.wasm') as Uint8Array), packs: among as InPagePack[] } }) }
    expect(start({ ...file, in: { pack: '/orivon/app/none', offset: 0 } })).toThrow('inPage.files[0].in.pack')
    expect(start({ ...file, in: { pack: file.in?.pack, offset: 1 } })).toThrow('inPage.files[0].in.offset')
    expect(start({ ...file, size: undefined })).toThrow('inPage.files[0].size')
    expect(start(file, [{ ...packs[0], size: undefined }])).toThrow('inPage.packs[0].size')
    expect(start(file, [packs[0], packs[0]])).toThrow('inPage.packs')
    expect(start(file, [{ ...packs[0], url: 'https://elsewhere.test/a' }])).toThrow('inPage.packs[0].url')
  })

  it('are refused at the call where the option is wrong', () => {
    const start = (file: unknown): (() => void) => () => { spawn('/later.wasm', [], { inPage: inPage([file as InPageFile], served.get('/later.wasm') as Uint8Array) }) }
    expect(start({ ...entry('a', small), size: -1 })).toThrow('inPage.files[0].size')
    expect(start({ ...entry('a', small), url: 'https://elsewhere.test/a' })).toThrow('inPage.files[0].url')
    expect(start({ ...pieced('b', big), size: 1 })).toThrow('pieces.parts')
  })
})
