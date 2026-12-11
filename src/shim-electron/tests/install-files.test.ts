// The files step over a site and a file system in memory (`support/packed-files.ts`): a first run, a run with
// nothing to do, a new stamp, a run that stops halfway, and what stops one.

import { describe, expect, it } from 'vitest'
import { WRITES_IN_FLIGHT, installPackedFiles, installRecordPath, unpackingLine, type InstallDeps } from '../install-files.js'
import { bytesOf, fakeSite, memoryFs, packFiles, type FakeSite, type MemoryFs, type Packed } from './support/packed-files.js'

const APP = '/orivon/app/.orivon/install/app'
const RECORD = installRecordPath(APP)

const FIRST = {
  'package.json': '{"name":"toy","main":"index.js"}',
  'static/first.sample': 'a sample file the app opens at its first start',
  'static/sound/done.wav': new Uint8Array(Array.from({ length: 70 }, (_value, at) => (at * 37) % 251)),
  'static/empty.txt': '',
  'static/poster.jpg': 'not really a picture'
}

interface Run {
  readonly site: FakeSite
  readonly disk: MemoryFs
  /** What the step said of its progress, each as `written/total`. */
  readonly progress: string[]
  install: (packed: Packed) => ReturnType<typeof installPackedFiles>
}

function setUp (chunk?: number): Run {
  const site = fakeSite(chunk)
  const disk = memoryFs()
  const progress: string[] = []
  const deps: InstallDeps = { fs: disk.promises, fetch: site.fetch, progress: (written, total) => { progress.push(`${String(written)}/${String(total)}`) } }
  return {
    site,
    disk,
    progress,
    install: async (packed) => {
      site.serve(packed)
      return await installPackedFiles({ files: { index: packed.indexUrl, stamp: packed.index.stamp }, appPath: APP }, deps)
    }
  }
}

/** The files under the app path, as text by their path under it. */
function installed (disk: MemoryFs): Record<string, string> {
  const found: Record<string, string> = {}
  for (const path of [...disk.files.keys()].sort()) {
    if (path.startsWith(`${APP}/`)) found[path.slice(APP.length + 1)] = disk.text(path) ?? ''
  }
  return found
}

const asText = (files: Readonly<Record<string, string | Uint8Array>>): Record<string, string> =>
  Object.fromEntries(Object.entries(files).sort(([a], [b]) => a < b ? -1 : 1).map(([path, content]) => [path, new TextDecoder().decode(bytesOf(content))]))

const writesOf = (disk: MemoryFs): string[] => disk.calls.filter((call) => call.startsWith('write ') && call !== `write ${RECORD}`).map((call) => call.slice(`write ${APP}/`.length))

async function failure (run: Promise<unknown>): Promise<{ name?: string, reason?: string, message: string, cause?: unknown }> {
  try { await run } catch (error) { return error as { message: string } }
  throw new Error('the run ended well')
}

describe('a first run', () => {
  it('writes every file under the app path, each folder made before its first file, and the stamp last', async () => {
    const { site, disk, progress, install } = setUp()
    const packed = packFiles(FIRST, 's1', 64)
    expect(packed.index.parts.map((part) => part.size)).toEqual([64, 64, 40])

    const done = await install(packed)
    expect(done).toEqual({ written: Object.keys(FIRST), removed: [] })
    expect(installed(disk)).toEqual(asText(FIRST))
    expect(disk.files.get(`${APP}/static/sound/done.wav`)).toEqual(FIRST['static/sound/done.wav'])
    expect(site.requested).toEqual([packed.indexUrl, ...packed.index.parts.map((part) => part.url)])

    // A folder is asked for once, before the first file in it.
    expect(disk.calls.filter((call) => call.startsWith('mkdir ')).sort()).toEqual([`mkdir ${APP}`, `mkdir ${APP}/static`, `mkdir ${APP}/static/sound`])
    for (const path of Object.keys(FIRST)) {
      const folder = `${APP}/${path}`.slice(0, `${APP}/${path}`.lastIndexOf('/'))
      expect(disk.calls.indexOf(`mkdir ${folder}`), path).toBeLessThan(disk.calls.indexOf(`write ${APP}/${path}`))
    }

    // The record is written before the first file, with no stamp, and again after the last, with it.
    const records = disk.calls.flatMap((call, at) => call === `write ${RECORD}` ? [at] : [])
    expect(records).toHaveLength(2)
    expect(records[0]).toBeLessThan(disk.calls.findIndex((call) => call.startsWith(`write ${APP}/`)))
    expect(records[1]).toBe(disk.calls.length - 1)
    expect(JSON.parse(disk.text(RECORD) ?? '')).toEqual({ schema: 1, stamp: 's1', files: packed.index.files.map(({ path, hash }) => ({ path, hash })) })

    expect(progress[0]).toBe('0/5')
    expect(progress.slice().sort()).toEqual(['0/5', '1/5', '2/5', '3/5', '4/5', '5/5'])
    expect(progress.at(-1)).toBe('5/5')
    expect(unpackingLine(3, 12)).toBe("Unpacking this Web3site's files: 3 of 12.")
  })

  it.each([[1], [3], [64], [1000], [0]])('cuts the files out of the parts wherever a chunk ends (chunks of %d bytes; 0: a response with no stream)', async (chunk) => {
    const { disk, install } = setUp(chunk)
    await install(packFiles(FIRST, 's1', 16))
    expect(installed(disk)).toEqual(asText(FIRST))
    expect(disk.files.get(`${APP}/static/sound/done.wav`)).toEqual(FIRST['static/sound/done.wav'])
    expect(disk.files.get(`${APP}/static/empty.txt`)).toEqual(new Uint8Array(0))
  })

  it('keeps no more writes in flight than its one limit, and reaches it', async () => {
    const { disk, install } = setUp(1000)
    const many = Object.fromEntries(Array.from({ length: 60 }, (_value, at) => [`data/${String(at)}.txt`, `file ${String(at)}`]))
    await install(packFiles(many, 's1'))
    expect(installed(disk)).toEqual(asText(many))
    expect(WRITES_IN_FLIGHT).toBe(8)
    expect(disk.peak()).toBe(WRITES_IN_FLIGHT)
  })

  it('writes nothing for an app that packs no file, and still keeps the stamp', async () => {
    const { disk, progress, install } = setUp()
    expect(await install(packFiles({}, 's0'))).toEqual({ written: [], removed: [] })
    expect(JSON.parse(disk.text(RECORD) ?? '')).toEqual({ schema: 1, stamp: 's0', files: [] })
    expect(progress).toEqual([])
  })
})

describe('a second run with the same stamp', () => {
  it('fetches nothing and writes nothing', async () => {
    const { site, disk, progress, install } = setUp()
    const packed = packFiles(FIRST, 's1', 64)
    await install(packed)
    site.requested.length = 0
    disk.calls.length = 0
    progress.length = 0

    expect(await install(packed)).toEqual({ written: [], removed: [] })
    expect(site.requested).toEqual([])
    expect(disk.calls).toEqual([])
    expect(progress).toEqual([])
  })
})

describe('a new stamp', () => {
  it('writes what changed, removes what is gone, and fetches only the parts that hold a file it writes', async () => {
    const { site, disk, install } = setUp()
    // Eight bytes a file and eight a part: each file has a part of its own.
    const before = { 'keep/a.txt': 'aaaaaaaa', 'keep/b.txt': 'bbbbbbbb', 'old/c.txt': 'cccccccc', 'mixed/d.txt': 'dddddddd', 'e.txt': 'eeeeeeee' }
    const after = { 'keep/a.txt': 'aaaaaaaa', 'keep/b.txt': 'BBBBBBBB', 'e.txt': 'eeeeeeee', 'new/f.txt': 'ffffffff' }
    await install(packFiles(before, 's1', 8))
    // A file the app itself wrote beside a packed one: its folder is not empty once the packed file is gone.
    disk.files.set(`${APP}/mixed/own.txt`, bytesOf('kept by the app'))
    site.requested.length = 0
    disk.calls.length = 0

    const next = packFiles(after, 's2', 8)
    expect(await install(next)).toEqual({ written: ['keep/b.txt', 'new/f.txt'], removed: ['old/c.txt', 'mixed/d.txt'] })
    expect(installed(disk)).toEqual({ ...asText(after), 'mixed/own.txt': 'kept by the app' })
    expect(site.requested).toEqual([next.indexUrl, next.index.parts[1]?.url, next.index.parts[3]?.url])
    expect(writesOf(disk)).toEqual(['keep/b.txt', 'new/f.txt'])
    expect(disk.calls.filter((call) => call.startsWith('rm '))).toEqual([`rm ${APP}/old/c.txt`, `rm ${APP}/mixed/d.txt`])
    // The folder the removal emptied goes; the one that still holds the app's own file stays.
    expect(disk.calls.filter((call) => call.startsWith('rmdir ')).sort()).toEqual([`rmdir ${APP}/mixed`, `rmdir ${APP}/old`])
    expect(JSON.parse(disk.text(RECORD) ?? '')).toMatchObject({ stamp: 's2', files: next.index.files.map(({ path, hash }) => ({ path, hash })) })

    // Nothing is removed before the new files are written.
    expect(disk.calls.findIndex((call) => call.startsWith('rm '))).toBeGreaterThan(disk.calls.lastIndexOf(`write ${APP}/new/f.txt`))
  })

  it('that changes only the stamp writes the stamp alone', async () => {
    const { site, disk, install } = setUp()
    await install(packFiles(FIRST, 's1', 64))
    site.requested.length = 0
    disk.calls.length = 0
    const same = packFiles(FIRST, 's2', 64)
    expect(await install(same)).toEqual({ written: [], removed: [] })
    expect(site.requested).toEqual([same.indexUrl])
    expect(disk.calls).toEqual([`write ${RECORD}`])
    expect(JSON.parse(disk.text(RECORD) ?? '')).toMatchObject({ stamp: 's2' })
  })
})

describe('a run that stops halfway', () => {
  it('names the file whose write failed, keeps no stamp, and the next run starts again', async () => {
    const { disk, install } = setUp()
    const packed = packFiles(FIRST, 's1', 64)
    const full = Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    disk.breakWrite(`${APP}/static/sound/done.wav`, full)

    const stopped = await failure(install(packed))
    expect(stopped.message).toContain("'static/sound/done.wav'")
    expect(stopped.message).toContain(`${APP}/static/sound/done.wav`)
    expect(stopped.message).toContain('ENOSPC: no space left on device, write')
    expect(stopped.cause).toBe(full)
    expect(JSON.parse(disk.text(RECORD) ?? '')).toMatchObject({ stamp: null })
    expect(disk.files.has(`${APP}/static/sound/done.wav`)).toBe(false)

    disk.breakWrite(`${APP}/static/sound/done.wav`, undefined)
    disk.calls.length = 0
    const again = await install(packed)
    expect(again.written).toEqual(Object.keys(FIRST))
    expect(installed(disk)).toEqual(asText(FIRST))
    expect(JSON.parse(disk.text(RECORD) ?? '')).toMatchObject({ stamp: 's1' })
  })

  it('trusts no file the stopped run was to write, whatever stamp comes next', async () => {
    const { disk, install } = setUp()
    await install(packFiles({ 'settings.json': 'first', 'kept.txt': 'same' }, 's1'))
    // The update writes `settings.json` and stops at `added.txt`.
    disk.breakWrite(`${APP}/added.txt`, new Error('EIO: i/o error, write'))
    await failure(install(packFiles({ 'settings.json': 'second', 'kept.txt': 'same', 'added.txt': 'new' }, 's2')))
    expect(disk.text(`${APP}/settings.json`)).toBe('second')

    // The next stamp holds the first content again: the record of the first run would call the file unchanged.
    disk.breakWrite(`${APP}/added.txt`, undefined)
    disk.calls.length = 0
    const done = await install(packFiles({ 'settings.json': 'first', 'kept.txt': 'same' }, 's3'))
    expect(done).toEqual({ written: ['settings.json'], removed: ['added.txt'] })
    expect(installed(disk)).toEqual({ 'kept.txt': 'same', 'settings.json': 'first' })
  })

  it('reads a record it cannot make sense of as no record', async () => {
    const { disk, install } = setUp()
    for (const record of ['not json', '[]', '{"schema":2,"stamp":"s1","files":[]}', '{"schema":1,"stamp":"s1","files":[{"path":7}]}']) {
      disk.files.set(RECORD, bytesOf(record))
      disk.calls.length = 0
      expect((await install(packFiles(FIRST, 's1', 64))).written, record).toEqual(Object.keys(FIRST))
    }
  })
})

describe('what stops a run', () => {
  it('an index that does not load, by its address and status', async () => {
    const { install } = setUp()
    const packed = packFiles(FIRST, 's1')
    const missing = { ...packed, site: new Map([...packed.site].filter(([url]) => url !== packed.indexUrl)) }
    const stopped = await failure(install(missing))
    expect(stopped.message).toContain(packed.indexUrl)
    expect(stopped.message).toContain('404')
  })

  it('an index of another stamp than the page was built with', async () => {
    const { site, disk } = setUp()
    const packed = packFiles(FIRST, 'older')
    site.serve(packed)
    const stopped = await failure(installPackedFiles({ files: { index: packed.indexUrl, stamp: 'newer' }, appPath: APP }, { fs: disk.promises, fetch: site.fetch }))
    expect(stopped.message).toContain("'older'")
    expect(stopped.message).toContain("'newer'")
    expect(disk.calls).toEqual([])
  })

  it('a malformed index, by the name its parser gives', async () => {
    const { site, disk } = setUp()
    site.files.set('files.json', bytesOf('{"schema":1,"stamp":"s1","parts":[],"files":[{"path":"../outside","size":0,"hash":"h","part":0,"offset":0}]}'))
    const stopped = await failure(installPackedFiles({ files: { index: 'files.json', stamp: 's1' }, appPath: APP }, { fs: disk.promises, fetch: site.fetch }))
    expect([stopped.name, stopped.reason]).toEqual(['FilesIndexError', 'file-path'])
    expect(disk.calls).toEqual([])
  })

  it('a part that does not load, and one that ends early, by its address', async () => {
    const packed = packFiles(FIRST, 's1', 64)
    const second = packed.index.parts[1]?.url ?? ''

    const gone = setUp()
    const stopped = await failure(gone.install({ ...packed, site: new Map([...packed.site].filter(([url]) => url !== second)) }))
    expect(stopped.message).toContain(second)
    expect(stopped.message).toContain('404')
    expect(JSON.parse(gone.disk.text(RECORD) ?? '')).toMatchObject({ stamp: null })

    const short = setUp()
    const cut = await failure(short.install({ ...packed, site: new Map([...packed.site, [second, (packed.site.get(second) ?? new Uint8Array()).slice(0, 60)]]) }))
    expect(cut.message).toContain(second)
    expect(cut.message).toContain('60')
    expect(cut.message).toContain('64')

    const long = setUp()
    const over = await failure(long.install({ ...packed, site: new Map([...packed.site, [second, new Uint8Array(70)]]) }))
    expect(over.message).toContain(second)
  })

  it('a fetch that fails outright, by the address it was for', async () => {
    const { disk } = setUp()
    const offline = new TypeError('Failed to fetch')
    const stopped = await failure(installPackedFiles({ files: { index: 'orivon-electron/files.json', stamp: 's1' }, appPath: APP }, { fs: disk.promises, fetch: async () => { throw offline } }))
    expect(stopped.message).toContain('orivon-electron/files.json')
    expect(stopped.message).toContain('Failed to fetch')
    expect(stopped.cause).toBe(offline)
  })

  it('a folder that cannot be made, by the file it was for', async () => {
    const { site, disk } = setUp()
    const packed = packFiles({ 'static/a.txt': 'a' }, 's1')
    site.serve(packed)
    const denied = Object.assign(new Error("EACCES: permission denied, mkdir '/orivon/app/.orivon/install/app/static'"), { code: 'EACCES' })
    const fs: InstallDeps['fs'] = {
      ...disk.promises,
      mkdir: async (path, options) => {
        if (path.endsWith('/static')) throw denied
        return await disk.promises.mkdir(path, options)
      }
    }
    const stopped = await failure(installPackedFiles({ files: { index: packed.indexUrl, stamp: 's1' }, appPath: APP }, { fs, fetch: site.fetch }))
    expect(stopped.message).toContain("'static/a.txt'")
    expect(stopped.message).toContain('EACCES')
  })
})
