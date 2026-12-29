// Names that differ by case only, on a disk that takes them for one. Each program runs on the folding disk through the
// shim's `fs`, and says what it said on Linux's own disk through Node's. That is kept in cased-names-linux.generated.ts,
// written on Linux by ORIVON_WRITE_LINUX_ANSWERS=1, and every run on Linux asks Node again.

import * as node from 'node:fs'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { type Disk, foldingDisk, type FoldingDisk } from '../../tests/support/folding-disk.js'
import { apartSegment, meetingKey } from '../case-names.js'
import { diskSegment, programSegment } from '../disk-segment.js'
import { LINUX_ANSWERS } from './cased-names-linux.generated.js'
import { type Fs, names, realm, said, text } from './support/cased-page.js'

const DISKS: readonly Disk[] = ['windows', 'macos']

let disk: FoldingDisk | undefined
const folders: string[] = []

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
  disk?.remove()
  disk = undefined
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

type Step = (fs: Fs, at: (path: string) => string) => unknown
const PROGRAMS: Readonly<Record<string, readonly Step[]>> = {
  'two files': [
    (fs, at) => { fs.writeFileSync(at('A'), 'upper') }, (fs, at) => { fs.writeFileSync(at('a'), 'lower') },
    (fs, at) => [text(fs, at('A')), text(fs, at('a'))], (fs, at) => names(fs, at('.')),
    (fs, at) => { fs.unlinkSync(at('A')) }, (fs, at) => [fs.existsSync(at('A')), text(fs, at('a'))], (fs, at) => names(fs, at('.')),
    (fs, at) => { fs.writeFileSync(at('A'), 'again') }, (fs, at) => [text(fs, at('A')), text(fs, at('a'))]
  ],
  'a look in another case': [
    (fs, at) => { fs.writeFileSync(at('Readme'), 'x') }, (fs, at) => fs.existsSync(at('readme')), (fs, at) => { fs.statSync(at('readme')) },
    (fs, at) => { fs.readFileSync(at('README')) }, (fs, at) => { fs.unlinkSync(at('readme')) }, (fs, at) => { fs.renameSync(at('readme'), at('x')) },
    (fs, at) => { fs.accessSync(at('readme')) }, (fs, at) => { fs.readdirSync(at('readme')) }, (fs, at) => names(fs, at('.'))
  ],
  folders: [
    (fs, at) => { fs.mkdirSync(at('Dir')) }, (fs, at) => { fs.mkdirSync(at('dir')) }, (fs, at) => { fs.mkdirSync(at('Dir')) },
    (fs, at) => { fs.mkdirSync(at('DIR/x/Y/y'), { recursive: true }) }, (fs, at) => { fs.writeFileSync(at('dir/f'), 'lower') },
    (fs, at) => { fs.writeFileSync(at('Dir/f'), 'upper') }, (fs, at) => ['dir', 'Dir', 'DIR'].map((each) => names(fs, at(each))),
    (fs, at) => { fs.readFileSync(at('DIR/f')) }, (fs, at) => { fs.rmdirSync(at('DIR')) }, (fs, at) => { fs.rmSync(at('Dir'), { recursive: true }) },
    (fs, at) => [names(fs, at('.')), text(fs, at('dir/f'))], (fs, at) => { fs.writeFileSync(at('Dir/f'), 'x') }
  ],
  'exclusive files': [
    (fs, at) => { fs.writeFileSync(at('Lock'), '1', { flag: 'wx' }) }, (fs, at) => { fs.writeFileSync(at('lock'), '2', { flag: 'wx' }) },
    (fs, at) => { fs.writeFileSync(at('lock'), '3', { flag: 'wx' }) }, (fs, at) => { fs.writeFileSync(at('Lock'), '3', { flag: 'wx' }) },
    (fs, at) => [text(fs, at('Lock')), text(fs, at('lock'))]
  ],
  renames: [
    (fs, at) => { fs.writeFileSync(at('a'), 'one') }, (fs, at) => { fs.renameSync(at('a'), at('A')) }, (fs, at) => [names(fs, at('.')), text(fs, at('A'))],
    (fs, at) => { fs.writeFileSync(at('a'), 'two') }, (fs, at) => { fs.writeFileSync(at('t'), 'three') }, (fs, at) => { fs.renameSync(at('t'), at('a')) },
    (fs, at) => [names(fs, at('.')), text(fs, at('A')), text(fs, at('a'))], (fs, at) => { fs.renameSync(at('a'), at('A')) }, (fs, at) => [names(fs, at('.')), text(fs, at('A'))],
    (fs, at) => { fs.mkdirSync(at('sub')) }, (fs, at) => { fs.writeFileSync(at('sub/f'), 'in') }, (fs, at) => { fs.renameSync(at('sub'), at('Sub')) },
    (fs, at) => [names(fs, at('.')), text(fs, at('Sub/f')), fs.existsSync(at('sub/f'))]
  ],
  links: [
    (fs, at) => { fs.writeFileSync(at('File'), 'bytes') }, (fs, at) => { fs.symlinkSync('File', at('file')) }, (fs, at) => { fs.linkSync(at('File'), at('FILE')) },
    (fs, at) => names(fs, at('.')), (fs, at) => [fs.readlinkSync(at('file')), text(fs, at('file')), text(fs, at('FILE'))], (fs, at) => fs.realpathSync(at('file')).split('/').pop(),
    (fs, at) => { fs.unlinkSync(at('File')) }, (fs, at) => [text(fs, at('FILE')), fs.existsSync(at('file'))]
  ],
  'three letters of one name, and accents': [
    ...['README', 'Readme', 'readme', '\u00c9t\u00e9', '\u00e9t\u00e9', 'e\u0301te\u0301', '\u00c9T\u00c9'].map((name): Step => (fs, at) => { fs.writeFileSync(at(name), name) }),
    (fs, at) => names(fs, at('.')).map((name) => [name, text(fs, at(name))]),
    (fs, at) => { fs.unlinkSync(at('\u00e9t\u00e9')) }, (fs, at) => names(fs, at('.'))
  ],
  'a long name': [
    (fs, at) => { fs.writeFileSync(at('n'.repeat(255)), 'x') }, (fs, at) => { fs.writeFileSync(at('n'.repeat(256)), 'x') }, (fs, at) => { fs.statSync(at('n'.repeat(256))) },
    (fs, at) => { fs.statSync(at(`none/${'n'.repeat(256)}`)) }, (fs, at) => { fs.mkdirSync(at('\u00e9'.repeat(128))) }, (fs, at) => names(fs, at('.')).length
  ],
  'appended and opened to be changed': [
    (fs, at) => { fs.writeFileSync(at('Log'), 'L') }, (fs, at) => { fs.appendFileSync(at('log'), 'l') }, (fs, at) => { fs.appendFileSync(at('Log'), 'L') }, (fs, at) => { fs.appendFileSync(at('log'), 'l') },
    (fs, at) => { fs.truncateSync(at('LOG'), 0) }, (fs, at) => [text(fs, at('Log')), text(fs, at('log')), fs.existsSync(at('LOG'))],
    (fs, at) => { fs.copyFileSync(at('Log'), at('LOG')) }, (fs, at) => names(fs, at('.')), (fs, at) => { fs.cpSync(at('.'), at('../copy'), { recursive: true }) }, (fs, at) => names(fs, at('../copy'))
  ]
}

const writes = process.env['ORIVON_WRITE_LINUX_ANSWERS'] === '1'
const asked: Record<string, readonly unknown[]> = {}
/** What `program` says on Linux, by its title. */
async function linuxSays (title: string, program: (root: string) => Promise<unknown[]>): Promise<readonly unknown[]> {
  if (process.platform !== 'linux') return LINUX_ANSWERS[title] as readonly unknown[]
  const folder = mkdtempSync(join(tmpdir(), 'orivon-linux-'))
  folders.push(folder)
  asked[title] = await program(folder)
  if (!writes) expect(LINUX_ANSWERS[title]).toEqual(asked[title])
  return asked[title]
}
afterAll(() => {
  if (!writes || process.platform !== 'linux') return
  const lines = Object.entries(asked).map(([title, answers]) => `  ${JSON.stringify(title)}: ${JSON.stringify(answers)}`.replace(/[^\x20-\x7e]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`))
  node.writeFileSync(fileURLToPath(new URL('./cased-names-linux.generated.ts', import.meta.url)), [
    '// Generated by cased-names.test.ts from Node on Linux: ORIVON_WRITE_LINUX_ANSWERS=1 npx vitest run src/shim/fs/tests/cased-names.test.ts',
    `export const LINUX_ANSWERS: Readonly<Record<string, readonly unknown[]>> = {\n${lines.join(',\n')}\n}`,
    ''
  ].join('\n'))
})

describe.each(DISKS)('names that meet on a disk of %s', (kind) => {
  for (const page of [false, true]) for (const [title, steps] of Object.entries(PROGRAMS)) {
    it(`${title}${page ? ', on a page' : ''}: as on Linux, and the same at the next visit`, async () => {
      // The answer to each step, and last the names that are left.
      const linux = await linuxSays(title, async (root) => {
        node.mkdirSync(join(root, 'in'))
        const answers: unknown[] = []
        for (const step of steps) answers.push(await said(() => step(node, (path) => join(root, 'in', path))))
        return [...answers, names(node, join(root, 'in'))]
      })
      disk = foldingDisk(kind)
      const fs = await realm(kind, disk, page)
      fs.mkdirSync('/orivon/app/in')
      for (const [nth, step] of steps.entries()) expect([nth, await said(() => step(fs, (path) => posix.join('/orivon/app/in', path)))]).toEqual([nth, linux[nth]])
      const again = await realm(kind, disk)
      expect(names(again, '/orivon/app/in')).toEqual(linux[steps.length])
    })
  }

  it('the calls that answer later do the same', async () => {
    disk = foldingDisk(kind)
    const program = async (fs: typeof node.promises, root: string): Promise<unknown[]> => {
      const out: unknown[] = []
      const step = async (run: () => Promise<unknown>): Promise<void> => { out.push(await said(run)) }
      await step(async () => { await fs.mkdir(`${root}/D/d/D`, { recursive: true }) })
      // All at once: of two names that meet neither is lost.
      await step(async () => { await Promise.all(['x', 'X', 'xY', 'Xy', 'XY', 'xy'].map(async (name) => { await fs.writeFile(`${root}/D/${name}`, name) })) })
      await step(async () => { await Promise.all(['k', 'K'].map(async (name) => { await fs.mkdir(`${root}/D/${name}`) })) })
      await step(async () => await Promise.all((await fs.readdir(`${root}/D`)).sort().map(async (name) => (await fs.stat(`${root}/D/${name}`)).isFile() ? await fs.readFile(`${root}/D/${name}`, 'utf8') : `${name}/`)))
      await step(async () => { await Promise.all([['x', 'M'], ['X', 'm']].map(async ([from, to]) => { await fs.rename(`${root}/D/${from as string}`, `${root}/D/${to as string}`) })) })
      await step(async () => [await fs.readFile(`${root}/D/M`, 'utf8'), await fs.readFile(`${root}/D/m`, 'utf8')])
      const handle = await fs.open(`${root}/D/Open`, 'w+')
      await handle.writeFile('upper')
      await step(async () => { await fs.open(`${root}/D/open`, 'r+') })
      await step(async () => { await fs.writeFile(`${root}/D/open`, 'lower') })
      await handle.close()
      await step(async () => [await fs.readFile(`${root}/D/Open`, 'utf8'), await fs.readFile(`${root}/D/open`, 'utf8')])
      await step(async () => (await fs.readdir(root, { recursive: true })).sort())
      return out
    }
    const fs = await realm(kind, disk)
    fs.mkdirSync('/orivon/app/r')
    expect(await program(fs.promises, '/orivon/app/r')).toEqual(await linuxSays('the calls that answer later', async (root) => await program(node.promises, root)))
  })

  it('a name that meets nothing is on the disk as it is, whatever its case, and one the page wrote too', async () => {
    disk = foldingDisk(kind)
    node.writeFileSync(join(disk.root, 'Page.TXT'), 'the page\'s')
    const fs = await realm(kind, disk)
    expect(fs.existsSync('/orivon/app/page.txt')).toBe(false)
    expect(text(fs, '/orivon/app/Page.TXT')).toBe('the page\'s')
    fs.writeFileSync('/orivon/app/README', 'x')
    expect(readdirSync(disk.root).filter((name) => !name.startsWith('.orivon'))).toEqual(['Page.TXT', 'README'])
    fs.writeFileSync('/orivon/app/readme', 'y')
    expect(readdirSync(disk.root)).toContain('readme\uf000')
  })

  it('a file too large for the page\'s blocking channel, beside one of another case', async () => {
    disk = foldingDisk(kind)
    const { orivon, sync } = disk
    // The browser takes a posted write while the page does not run.
    Object.assign(orivon.fs, { writeFile: async (path: string, data: Uint8Array) => { sync['writeFile']!(path, data) } })
    const fs = await realm(kind, disk, true)
    fs.mkdirSync('/orivon/app/d')
    fs.writeFileSync('/orivon/app/d/Big', 'small')
    fs.writeFileSync('/orivon/app/d/big', new Uint8Array(3 * 1024 * 1024))
    expect([text(fs, '/orivon/app/d/Big'), fs.statSync('/orivon/app/d/big').size, names(fs, '/orivon/app/d')]).toEqual(['small', 3 * 1024 * 1024, ['Big', 'big']])
  })

  it('a watcher hears each under its own name', async () => {
    disk = foldingDisk(kind)
    const fs = await realm(kind, disk)
    fs.mkdirSync('/orivon/app/w')
    const heard = new Set<unknown>()
    const watcher = fs.watch('/orivon/app/w', (_kind, name) => { heard.add(name) })
    fs.writeFileSync('/orivon/app/w/A', '1')
    fs.writeFileSync('/orivon/app/w/a', '2')
    await vi.waitFor(() => { expect([...heard].sort()).toEqual(['A', 'a']) })
    watcher.close()
  })

  it('what the page changes past the shim is met', async () => {
    disk = foldingDisk(kind)
    const { root } = disk
    const fs = await realm(kind, disk)
    fs.mkdirSync('/orivon/app/d')
    expect(fs.existsSync('/orivon/app/d/new')).toBe(false)
    node.writeFileSync(join(root, 'd', 'New'), 'the page\'s')
    // Nothing is said to be there under a name it has not, and nothing of the page's is written over.
    expect(fs.existsSync('/orivon/app/d/new')).toBe(false)
    fs.writeFileSync('/orivon/app/d/new', 'a program\'s')
    expect([text(fs, '/orivon/app/d/New'), text(fs, '/orivon/app/d/new')]).toEqual(['the page\'s', 'a program\'s'])
    node.writeFileSync(join(root, 'd', 'Other'), 'the page\'s')
    fs.renameSync('/orivon/app/d/new', '/orivon/app/d/other')
    expect(names(fs, '/orivon/app/d')).toEqual(['New', 'Other', 'other'])
    node.unlinkSync(join(root, 'd', 'New'))
    expect(fs.existsSync('/orivon/app/d/New')).toBe(false)
  })

  it('a name another program changes only the case of is noticed within two seconds', async () => {
    disk = foldingDisk(kind)
    const { root } = disk
    const fs = await realm(kind, disk)
    fs.mkdirSync('/orivon/app/d')
    fs.writeFileSync('/orivon/app/d/a', 'x')
    expect(fs.existsSync('/orivon/app/d/a')).toBe(true)
    node.renameSync(join(root, 'd', 'a'), join(root, 'd', 'A'))
    const later = Date.now() + 2100
    vi.spyOn(Date, 'now').mockReturnValue(later)
    expect([fs.existsSync('/orivon/app/d/a'), fs.existsSync('/orivon/app/d/A')]).toEqual([false, true])
    vi.restoreAllMocks()
  })

  it('a program ended between any two calls leaves only names Linux could have left', async () => {
    const program: ReadonlyArray<(fs: Fs) => void> = [
      (fs) => { fs.writeFileSync('/orivon/app/d/A', 'upper') }, (fs) => { fs.writeFileSync('/orivon/app/d/a', 'lower') }, (fs) => { fs.renameSync('/orivon/app/d/a', '/orivon/app/d/A') },
      (fs) => { fs.renameSync('/orivon/app/d/A', '/orivon/app/d/a') }, (fs) => { fs.mkdirSync('/orivon/app/d/K') }, (fs) => { fs.mkdirSync('/orivon/app/d/k') }
    ]
    const states = [[], ['A'], ['A', 'a'], ['A'], ['a'], ['K', 'a'], ['K', 'a', 'k']].map((each) => each.join())
    for (let end = 1; ; end++) {
      const on = foldingDisk(kind)
      try {
        const fs = await realm(kind, on)
        fs.mkdirSync('/orivon/app/d')
        let left = end
        on.before = () => { if (--left <= 0) throw new Error('ended') }
        let ended = false
        for (const step of program) try { step(fs) } catch { ended = true; break }
        on.before = undefined
        const after = await realm(kind, on)
        const now = names(after, '/orivon/app/d')
        expect(states).toContain(now.join())
        for (const name of now) if (/a/i.test(name)) expect(['', 'upper', 'lower']).toContain(text(after, `/orivon/app/d/${name}`))
        if (!ended) return
      } finally {
        on.remove()
      }
    }
  })

  it('an ordinary path costs one listing a folder', async () => {
    disk = foldingDisk(kind)
    node.mkdirSync(join(disk.root, 'm/lib'), { recursive: true })
    for (let at = 0; at < 50; at++) node.writeFileSync(join(disk.root, 'm/lib', `f${String(at)}.js`), 'x')
    const fs = await realm(kind, disk)
    fs.existsSync('/orivon/app/m')
    disk.asked = []
    for (let at = 0; at < 50; at++) { fs.statSync(`/orivon/app/m/lib/f${String(at)}.js`); fs.existsSync(`/orivon/app/m/lib/f${String(at)}.json`) }
    expect(disk.asked.filter((each) => /^readdir (?!\.orivon)/.test(each))).toEqual(['readdir m', 'readdir m/lib'])
    expect(disk.asked.filter((each) => each.startsWith('stat')).length).toBeLessThanOrEqual(100)
    // On Linux nothing is listed at all.
    vi.resetModules()
    vi.stubGlobal('navigator', { platform: 'Linux x86_64', locks: navigator.locks })
    const linux = await import('../fs.js') as unknown as Fs
    linux.existsSync('/orivon/app/m')
    linux.statSync('/orivon/app/m/lib/f0.js')
    disk.asked = []
    for (let at = 0; at < 50; at++) linux.statSync(`/orivon/app/m/lib/f${String(at)}.js`)
    expect(disk.asked).toHaveLength(50)
  })
})

describe('a browser that does not list the root', () => {
  it('keeps the names of every folder in it apart', async () => {
    disk = foldingDisk('windows', false)
    const fs = await realm('windows', disk)
    fs.mkdirSync('/orivon/app/d')
    fs.writeFileSync('/orivon/app/d/A', 'upper')
    fs.writeFileSync('/orivon/app/d/a', 'lower')
    expect([text(fs, '/orivon/app/d/A'), text(fs, '/orivon/app/d/a')]).toEqual(['upper', 'lower'])
  })
})

describe('the name of a file kept apart', () => {
  const NAMES = ['a', 'A', 'aB', 'README', 'aux.c', 'AUX', 'a\\B', 'x\uf041', '\uf000', '\u00e9', '\u00c9', 'e\u0301', '\ud83d\ude00A', '\udcffZ', 'c:x', 'dot.', '\u00df', 'ss']
  it('is given back, is no other name\'s, and meets nothing', () => {
    for (const windows of [true, false]) {
      const seen = new Map<string, string>()
      for (const name of NAMES) {
        const plain = diskSegment(name, windows)
        const apart = apartSegment(plain)
        expect(programSegment(apart, windows, true)).toBe(name)
        expect(programSegment(plain, windows, true)).toBe(name)
        for (const each of [plain, apart]) expect(seen.has(each)).toBe(false)
        seen.set(plain, name).set(apart, name)
      }
      const aparts = NAMES.map((name) => meetingKey(apartSegment(diskSegment(name, windows))))
      expect(new Set(aparts).size).toBe(NAMES.length)
    }
  })
})
