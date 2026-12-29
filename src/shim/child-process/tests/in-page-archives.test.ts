// What a program in the page comes with: archives of many files, a program in several parts, files of its own below /usr,
// and itself at a path there. What it prints is what the same program built for Linux prints as an ordinary user, with the
// same files at the same paths (../../wasix/tests/fixtures/brought-files.expected.txt).

import { once } from 'node:events'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fixture } from '../../wasix/tests/support/fixture.js'
import type { InPageArchive, InPageOption } from '../in-page-option.js'
import { type ChildProcess, spawn } from '../index.js'
import { fetched, openPage, ORIGIN, removeSite, root, served, setUpSite, sha256, spawns } from './support/program-site.js'

vi.mock('../../worker/launch-wasix.js', async (original) => ({
  ...await original<typeof import('../../worker/launch-wasix.js')>(),
  loadChildRuntime: () => undefined,
  createChildWorker: (await import('./support/program-site.js')).newKernel
}))

const program = fixture('brought-files')
const SELF = '/usr/bin/brought-files'
const text = (value: string): Uint8Array => new TextEncoder().encode(value)
const lines = readFileSync(fileURLToPath(new URL('../../wasix/tests/fixtures/brought-files.expected.txt', import.meta.url)), 'utf8').split('\n')

/** An archive the site serves at `url`, of `files` by their paths. */
function archive (url: string, files: Readonly<Record<string, string>>, mode?: number): InPageArchive {
  let offset = 0
  const entries = Object.entries(files).map(([path, content]) => {
    const size = text(content).length
    offset += size
    return { path, offset: offset - size, size, ...(mode === undefined ? {} : { mode }) }
  })
  const bytes = text(Object.values(files).join(''))
  served.set(url, bytes)
  return { url, sha256: sha256(bytes), files: entries }
}

let own: InPageArchive
let app: InPageArchive
const PARTS = ['/parts/0', '/parts/1', '/parts/2']

beforeAll(async () => {
  await setUpSite()
  const third = Math.ceil(program.length / 3)
  PARTS.forEach((path, at) => { served.set(path, program.slice(at * third, (at + 1) * third)) })
  served.set('/brought.wasm', program)
  // `env`, which a script's first line names, is one of the programs this package carries.
  served.set('/orivon-programs/toybox.wasm.gz', readFileSync(fileURLToPath(new URL('../../wasix/programs/toybox.wasm.gz', import.meta.url))))
  own = archive('/own.pack', {
    '/usr/lib/brought/data.txt': 'the data\n', '/usr/lib/brought/deep/more.bin': 'more', '/usr/bin/brought-script': '#!/usr/bin/env brought-files\n'
  })
  app = archive('/app.pack', { '/orivon/app/readme': 'project', '/orivon/app/src/main.js': 'console.log(1)\n' })
}, 60_000)
beforeEach(async () => { await openPage() })
afterAll(() => {
  vi.unstubAllGlobals()
  removeSite()
})

const whole = (more: Partial<InPageOption> = {}): InPageOption => ({ sha256: sha256(program), url: PARTS, path: SELF, archives: [own, app], ...more })

async function run (args: readonly string[], inPage: InPageOption = whole(), command = 'brought-files'): Promise<{ out: string, code: number | null, error: Error | undefined }> {
  const child: ChildProcess = spawn(command, args, { env: { FROM: 'the-page', PATH: '/usr/bin' }, inPage })
  let out = ''
  let error: Error | undefined
  child.on('error', (failure: Error) => { error = failure })
  child.stdout?.on('data', (data: Buffer) => { out += data.toString() })
  child.stderr?.on('data', (data: Buffer) => { out += data.toString() })
  const code = await new Promise<number | null>((resolve) => { child.on('close', resolve) })
  return { out, code, error }
}

describe('a program with files of its own and a project, from archives', () => {
  it.each([
    [0, 1, ['args', 'one', 'two words']],
    [1, 5, ['see', '/usr/lib/brought/data.txt', '/usr/lib/brought/deep', '/usr/lib/brought/none', '/usr/bin/brought-script']],
    [5, 9, ['list', '/usr/lib/brought', '/usr/lib/brought/deep', '/orivon/app', '/orivon/app/src']],
    [9, 10, ['walk', '/usr/lib/brought']],
    [10, 12, ['again', SELF, 'args', 'child']],
    [12, 14, ['again', '/usr/bin/brought-script', 'args']]
  ])('answers as on Linux, lines %i to %i', async (from, to, args) => {
    const { out, error } = await run(args)
    expect(error).toBeUndefined()
    expect(out.split('\n').filter((line) => line !== '')).toEqual(lines.slice(from, to))
  })

  it('has each archive read once for the page, and hands every start the same memory', async () => {
    fetched.length = 0
    await Promise.all([run(['walk', '/orivon/app']), run(['walk', '/orivon/app'])])
    expect(fetched).toEqual([])
    const [one, two] = spawns.slice(-2)
    expect(one?.archives?.[0]?.bytes.buffer).toBeInstanceOf(SharedArrayBuffer)
    expect(one?.archives?.[0]?.bytes.buffer).toBe(two?.archives?.[0]?.bytes.buffer)
  })

  it('is read from gzip copies, by the page and by the Worker', async () => {
    const copies = [own, app].map((each): InPageArchive => {
      const url = `${String(each.url)}.gzip`
      served.set(url, gzipSync(served.get(String(each.url)) as Uint8Array))
      return { ...each, url, gzip: true }
    })
    for (const ahead of [undefined, true] as const) {
      const { out } = await run(['see', '/usr/lib/brought/data.txt', '/usr/lib/brought/deep', '/usr/lib/brought/none', '/usr/bin/brought-script'], whole({ archives: copies, ...(ahead === undefined ? {} : { ahead }) }))
      expect(out.split('\n').filter((line) => line !== '')).toEqual(lines.slice(1, 5))
    }
  })

  it('leaves nothing of it in the site\'s folder', () => {
    expect(readdirSync(root).filter((name) => ['usr', 'readme', 'src'].includes(name))).toEqual([])
  })

  it('has the mode an archive gives a file', async () => {
    const { out } = await run(['see', '/usr/lib/plain'], whole({ archives: [archive('/mode.pack', { '/usr/lib/plain': 'x' }, 0o755)] }))
    expect(out).toContain('mode 755')
  })

  it('keeps them from a program that did not bring them', async () => {
    const { out } = await run(['see', '/usr/lib/brought/data.txt'], { sha256: sha256(program) }, '/brought.wasm')
    expect(out).toBe('/usr/lib/brought/data.txt: No such file or directory\n')
  })

  it('never stands over a file of the site\'s own folder', async () => {
    mkdirSync(join(root, 'usr/lib/brought'), { recursive: true })
    writeFileSync(join(root, 'usr/lib/brought/data.txt'), 'the site\'s')
    const { out } = await run(['see', '/usr/lib/brought/data.txt', '/usr/lib/brought/deep/more.bin'])
    expect(out).toContain("data.txt: 10 bytes, mode 644, 'the site's'")
    expect(out).toContain("more.bin: 4 bytes, mode 644, 'more'")
  })
})

describe('a file below /usr that is listed with its size', () => {
  const at = (path: string, content: string, more: object = {}): NonNullable<InPageOption['files']>[number] => {
    served.set(`/later${path}`, text(content))
    return { path, url: `/later${path}`, sha256: sha256(text(content)), size: text(content).length, mtime: 1_600_000_000_000, ...more }
  }

  it('is there from the start, fetched by the kernel when it is opened, and nothing changes it', async () => {
    const parts = ['the first piece, ', 'the second'].map((part, index) => { served.set(`/piece/${String(index)}`, text(part)); return { url: `/piece/${String(index)}`, sha256: sha256(text(part)) } })
    const files = [
      at('/usr/lib/later/data.txt', 'fetched when opened'), at('/usr/bin/later-script', '#!/usr/bin/env brought-files\n', { executable: true }),
      { path: '/usr/lib/later/pieces', sha256: sha256(text('the first piece, the second')), size: 27, pieces: { size: 17, parts } }
    ]
    fetched.length = 0
    const { out, error } = await run(['see', ...files.map(({ path }) => path)], whole({ files, archives: [] }))
    expect(error).toBeUndefined()
    const refused = 'write refused, access refused, remove refused'
    expect(out).toBe(`/usr/lib/later/data.txt: 19 bytes, mode 644, 'fetched when ope', run 0, ${refused}\n/usr/bin/later-script: 29 bytes, mode 755, '#!/usr/bin/env b', run 1, ${refused}\n` +
      `/usr/lib/later/pieces: 27 bytes, mode 644, 'the first piece,', run 0, ${refused}\n`)
    expect(fetched.filter((path) => path.startsWith('/later') || path.startsWith('/piece'))).toEqual([])
    expect((await run(['list', '/usr/lib/later'], whole({ files, archives: [own] }))).out).toBe('/usr/lib/later: data.txt pieces\n')
    expect((await run(['again', '/usr/bin/later-script', 'args'], whole({ files, archives: [] }))).out).toContain('[/usr/bin/later-script] [args] from the-page')
    expect(readdirSync(root)).not.toContain('later')
  })

  it('may lie in a pack, and is no neighbour\'s bytes', async () => {
    const pack = text('one two three')
    served.set('/small.pack', pack)
    const packs = [{ path: '/orivon/app/.packs/0', url: '/small.pack', sha256: sha256(pack), size: pack.length }]
    const files = [['/usr/lib/packed/two', 4, 3], ['/orivon/app/three', 8, 5]].map(([path, offset, size]) => ({ path: path as string, sha256: 'a'.repeat(64), size: size as number, in: { pack: '/orivon/app/.packs/0', offset: offset as number } }))
    const { out } = await run(['see', ...files.map(({ path }) => path), '/orivon/app/.packs/0'], whole({ files, packs, archives: [] }))
    expect(out).toContain("/usr/lib/packed/two: 3 bytes, mode 644, 'two', run 0")
    expect(out).toContain("/orivon/app/three: 5 bytes, mode 644, 'three', run 0")
    expect(out).toContain('/orivon/app/.packs/0: No such file or directory')
  })

  it('gives nothing of a file that is not the listed one', async () => {
    const file = { ...at('/usr/lib/later/data.txt', 'as listed'), url: '/later/other' }
    served.set('/later/other', text('as served'))
    const { out } = await run(['see', '/usr/lib/later/data.txt'], whole({ files: [file], archives: [] }))
    expect(out).toContain("data.txt: 9 bytes, mode 644, '', run 0")
  })

  it('has one address, and parts only as pieces with a hash each', () => {
    const file = { ...at('/usr/lib/later/data.txt', 'x'), url: ['/a', '/b'] }
    expect(() => spawn('x', [], { inPage: whole({ files: [file] }) })).toThrow('inPage.files[0].url')
  })
})

describe('a large file of an archive', () => {
  it('is its own bytes and no neighbour\'s where a thread of the program reads it by itself', async () => {
    const files = { '/orivon/app/before': 'b'.repeat(40_000), '/orivon/app/large': 'l'.repeat(50_000), '/orivon/app/after': 'a'.repeat(40_000) }
    const { out } = await run(['see', ...Object.keys(files)], whole({ archives: [archive('/large.pack', files)] }))
    expect(out.split('\n').slice(0, 3).map((line) => /(\d+) bytes.*'(.*)', run/.exec(line)?.slice(1))).toEqual([['40000', 'b'.repeat(16)], ['50000', 'l'.repeat(16)], ['40000', 'a'.repeat(16)]])
  })
})

describe('where the Worker reads them itself', () => {
  it('is the same, for a program in parts too', async () => {
    vi.resetModules()
    const { spawn: fresh } = await import('../index.js')
    const child = fresh('brought-files', ['see', '/usr/lib/brought/data.txt', '/orivon/app/src/main.js'], { env: {}, inPage: whole({ ahead: true }) })
    let out = ''
    child.stdout?.on('data', (data: Buffer) => { out += data.toString() })
    expect(await once(child, 'close')).toEqual([0, null])
    expect(spawns.at(-1)).toMatchObject({ filesAhead: true })
    expect(spawns.at(-1)?.archives).toBeUndefined()
    expect(out).toContain("main.js: 15 bytes, mode 644, 'console.log(1).'")
  })
})

describe('what is checked before a byte runs', () => {
  it('is the hash of the whole program, whichever part is another', async () => {
    const parts = [PARTS[0] as string, PARTS[2] as string, PARTS[1] as string]
    const { error, out } = await run(['args'], whole({ url: parts }))
    expect(error).toMatchObject({ code: 'ENOENT', orivonCode: 'unavailable' })
    expect(error?.message).toContain('its SHA-256 differs')
    expect(out).toBe('')
  })

  it('is the hash of an archive, and that each of its files is in it', async () => {
    const other = await run(['args'], whole({ archives: [{ ...own, sha256: sha256(program) }] }))
    expect(other.error?.message).toContain('/own.pack is not the file asked for: its SHA-256 differs')
    const past = await run(['args'], whole({ archives: [{ ...own, files: [{ path: '/usr/lib/past', offset: 10, size: 1000 }] }] }))
    expect(past.error?.message).toContain('/usr/lib/past lies past the end of its archive')
    const gone = await run(['args'], whole({ archives: [{ ...own, url: '/none.pack' }] }))
    expect(gone.error?.message).toContain('/none.pack could not be read: the site answered 404')
  })

  it('reads 64 answers of the site at a time, and no more', async () => {
    let now = 0
    let most = 0
    const read = globalThis.fetch
    vi.stubGlobal('fetch', async (url: string) => {
      most = Math.max(most, ++now)
      await new Promise((resolve) => { setTimeout(resolve, 1) })
      try { return await read(url) } finally { now-- }
    })
    const files = Array.from({ length: 300 }, (_, at) => {
      const bytes = text(`file ${String(at)}`)
      served.set(`/many/${String(at)}`, bytes)
      return { path: `/orivon/app/many/${String(at)}`, url: `/many/${String(at)}`, sha256: sha256(bytes) }
    })
    const { out } = await run(['walk', '/orivon/app/many'], whole({ files, archives: [] }))
    expect(out).toBe('300 files, 2290 bytes\n')
    expect(most).toBe(64)
  })
})

describe('a place that is refused at the call', () => {
  const at = (path: string): InPageArchive => ({ url: '/own.pack', sha256: 'a'.repeat(64), files: [{ path, offset: 0, size: 1 }] })
  it.each([
    '/usr/lib/../../etc/passwd', '/usr/../orivon/app/x', '/usr/lib/./x', '/usr//x', '/usr/', '/usr', '/usr/lib/a\0b', 'usr/lib/x',
    '/orivon/x', '/orivon/picked/x', '/orivon/app', '/proc/self/exe', '/dev/null', '/etc/passwd', '/bin/sh', '/tmp/x', '/sys/x', '/x'
  ])('%j', (path) => {
    const invalid = expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }) as Error
    expect(() => spawn('x', [], { inPage: whole({ archives: [at(path)] }) })).toThrow(invalid)
    expect(() => spawn('x', [], { inPage: whole({ archives: [], files: [{ path, url: '/own.pack', sha256: 'a'.repeat(64) }] }) })).toThrow(invalid)
    expect(() => spawn('x', [], { inPage: whole({ archives: [], path }) })).toThrow(invalid)
  })

  it('the program\'s own place is below /usr, never among the app\'s files', () => {
    expect(() => spawn('x', [], { inPage: whole({ path: '/orivon/app/tool' }) })).toThrow(/below \/usr\//)
  })

  it.each([
    ['the program\'s own path again, with other bytes', [at(SELF)]],
    ['one path in two archives', [at('/usr/lib/x'), at('/usr/lib/x')]],
    ['a file inside a file', [at('/usr/lib/x'), at('/usr/lib/x/y')]],
    ['an offset that is none', [{ ...at('/usr/lib/x'), files: [{ path: '/usr/lib/x', offset: -1, size: 1 }] }]],
    ['a mode with more than permissions', [{ ...at('/usr/lib/x'), files: [{ path: '/usr/lib/x', offset: 0, size: 1, mode: 0o4755 }] }]],
    ['an address elsewhere', [{ ...at('/usr/lib/x'), url: ['/a', `${ORIGIN}.other/b`] }]],
    ['no address', [{ ...at('/usr/lib/x'), url: [] }]]
  ])('%s', (_what, archives) => {
    expect(() => spawn('x', [], { inPage: whole({ archives }) })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }) as Error)
  })
})
