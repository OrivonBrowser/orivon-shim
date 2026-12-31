// What a folder is remembered to hold, on a disk that takes `A` for `a`, where it is out of date or cannot be had: no file
// is written over, hidden or shown under another's name for it.

import * as node from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Disk, foldingDisk, type FoldingDisk } from '../../tests/support/folding-disk.js'
import { SPAWN_SYNC } from '../../worker/sync-channel.js'
import { forgetClock, names, PLATFORM, realm, realms, said, text } from './support/cased-page.js'

const DISKS: readonly Disk[] = ['windows', 'macos']
const AN_HOUR_AGO = Date.now() / 1000 - 3600
const APP = '/orivon/app'

let disk: FoldingDisk
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetModules()
  forgetClock()
  disk?.remove()
})

const refusal = (code: string, message = code): Error => Object.assign(new Error(message), { name: 'OrivonError', code })
/** Has every listing of `folder` refused, `times` over. */
function refuseListing (folder: string, error: Error, times = Infinity): void {
  let left = times
  disk.before = (call, path) => { if (call === 'readdir' && path === folder && left-- > 0) throw error }
}
const wait = (ms: number): void => { const at = Date.now() + ms; vi.spyOn(Date, 'now').mockReturnValue(at) }

describe.each(DISKS)('what is remembered of a folder on a disk of %s', (kind) => {
  it('is another\'s once an older folder has taken its place', async () => {
    disk = foldingDisk(kind)
    const { root } = disk
    for (const [folder, name] of [['v1', 'Readme'], ['v2', 'readme']] as const) {
      node.mkdirSync(join(root, 'd', folder), { recursive: true })
      node.writeFileSync(join(root, 'd', folder, name), folder)
      node.utimesSync(join(root, 'd', folder), AN_HOUR_AGO, AN_HOUR_AGO)
    }
    const fs = await realm(kind, disk)
    expect(text(fs, `${APP}/d/v1/Readme`)).toBe('v1')
    node.renameSync(join(root, 'd/v1'), join(root, 'd/old'))
    node.renameSync(join(root, 'd/v2'), join(root, 'd/v1'))
    wait(2100)
    expect([fs.existsSync(`${APP}/d/v1/Readme`), await said(() => text(fs, `${APP}/d/v1/readme`))]).toEqual([false, 'v2'])
  })

  it('is nothing once the folder was removed and made anew', async () => {
    disk = foldingDisk(kind)
    const fs = await realm(kind, disk)
    fs.mkdirSync(`${APP}/d/x`, { recursive: true })
    fs.writeFileSync(`${APP}/d/x/A`, 'old')
    node.rmSync(join(disk.root, 'd/x'), { recursive: true })
    fs.rmSync(`${APP}/d/x`, { recursive: true, force: true })
    fs.mkdirSync(`${APP}/d/x`)
    node.writeFileSync(join(disk.root, 'd/x/a'), 'new')
    expect([fs.existsSync(`${APP}/d/x/A`), text(fs, `${APP}/d/x/a`)]).toEqual([false, 'new'])
  })

  it.each(['timeout', 'internal', 'denied'])('is not guessed at where the folder cannot be listed (%s): nothing is written over', async (code) => {
    disk = foldingDisk(kind)
    node.mkdirSync(join(disk.root, 'd'))
    node.writeFileSync(join(disk.root, 'd/Readme'), 'kept')
    const calls: ReadonlyArray<(fs: typeof node) => unknown> = [
      (fs) => { fs.writeFileSync(`${APP}/d/readme`, 'x') }, async (fs) => { await fs.promises.writeFile(`${APP}/d/readme`, 'x') },
      (fs) => { fs.unlinkSync(`${APP}/d/readme`) }, (fs) => { fs.renameSync(`${APP}/d/readme`, `${APP}/d/y`) }, (fs) => { fs.truncateSync(`${APP}/d/readme`) },
      (fs) => { fs.renameSync(`${APP}/other`, `${APP}/d/readme`) }
    ]
    for (const call of calls) {
      const fs = await realm(kind, disk)
      node.writeFileSync(join(disk.root, 'other'), 'other')
      refuseListing('d', refusal(code))
      expect(await said(() => call(fs))).not.toBe('done')
      disk.before = undefined
      expect([node.readdirSync(join(disk.root, 'd')), node.readFileSync(join(disk.root, 'd/Readme'), 'utf8')]).toEqual([['Readme'], 'kept'])
    }
  })

  it('does not lead into a folder of another case that another program has just made', async () => {
    const calls: ReadonlyArray<(fs: typeof node) => unknown> = [
      (fs) => { fs.writeFileSync(`${APP}/d/Dir/x`, 'mine') }, async (fs) => { await fs.promises.writeFile(`${APP}/d/Dir/x`, 'mine') }, (fs) => { fs.mkdirSync(`${APP}/d/Dir/y`) },
      (fs) => { fs.renameSync(`${APP}/d/file`, `${APP}/d/Dir/x`) }, (fs) => { fs.copyFileSync(`${APP}/d/file`, `${APP}/d/Dir/z`) }, (fs) => { fs.rmSync(`${APP}/d/Dir/x`) }
    ]
    for (const call of calls) {
      disk = foldingDisk(kind)
      node.mkdirSync(join(disk.root, 'd'))
      node.writeFileSync(join(disk.root, 'd/file'), 'file')
      const fs = await realm(kind, disk)
      expect(fs.existsSync(`${APP}/d/Dir`)).toBe(false)
      node.mkdirSync(join(disk.root, 'd/dir'))
      node.writeFileSync(join(disk.root, 'd/dir/x'), 'another\'s')
      expect(await said(() => call(fs))).toBe('ENOENT')
      expect([node.readdirSync(join(disk.root, 'd/dir')), node.readFileSync(join(disk.root, 'd/dir/x'), 'utf8')]).toEqual([['x'], 'another\'s'])
      disk.remove()
    }
  })

  it('is asked for again at the root after one refusal', async () => {
    disk = foldingDisk(kind)
    node.writeFileSync(join(disk.root, 'Readme'), 'kept')
    const fs = await realm(kind, disk)
    refuseListing('.', refusal('timeout'), 1)
    await said(() => fs.existsSync(`${APP}/x`))
    fs.writeFileSync(`${APP}/readme`, 'mine')
    expect([text(fs, `${APP}/Readme`), text(fs, `${APP}/readme`)]).toEqual(['kept', 'mine'])
  })

  it('is the disk\'s word in a folder too large for a page\'s blocking listing', async () => {
    disk = foldingDisk(kind)
    const fs = await realm(kind, disk, true)
    fs.mkdirSync(`${APP}/d`)
    fs.writeFileSync(`${APP}/d/a`, 'a')
    const again = await realm(kind, disk, true)
    refuseListing('d', refusal('limit', 'this folder holds too many entries for a synchronous call; use the asynchronous call'))
    expect([text(again, `${APP}/d/a`), again.existsSync(`${APP}/d/none`)]).toEqual(['a', false])
    again.writeFileSync(`${APP}/d/b`, 'b')
    expect(text(again, `${APP}/d/b`)).toBe('b')
  })

  it('a file opened that turns out to need another look is closed where the look is refused', async () => {
    disk = foldingDisk(kind)
    node.mkdirSync(join(disk.root, 'd'))
    let open = 0
    const { open: opens } = disk.orivon.fs as unknown as { open: (...args: unknown[]) => Promise<{ close: () => Promise<void> }> }
    Object.assign(disk.orivon.fs, {
      open: async (...args: unknown[]) => {
        const handle = await opens(...args)
        open++
        const { close } = handle
        return Object.assign(handle, { close: async () => { open--; await close() } })
      }
    })
    const fs = await realm(kind, disk)
    expect(fs.existsSync(`${APP}/d/x`)).toBe(false)
    node.writeFileSync(join(disk.root, 'd/x'), 'x')
    refuseListing('d', refusal('timeout'))
    await expect(fs.promises.open(`${APP}/d/x`, 'r')).rejects.toBeDefined()
    expect(open).toBe(0)
  })

  it('is asked for again after a synchronous child, whose word of what it did comes later', async () => {
    disk = foldingDisk(kind)
    const { root } = disk
    const fs = await realm(kind, disk)
    fs.mkdirSync(`${APP}/d`)
    fs.writeFileSync(`${APP}/d/Readme`, 'x')
    Object.assign((globalThis as unknown as { orivon: object }).orivon, {
      [SPAWN_SYNC]: () => {
        node.renameSync(join(root, 'd/Readme'), join(root, 'd/readme'))
        return { pid: 2, stdout: null, stderr: null, status: 0, signal: null }
      }
    })
    const { spawnSync } = await import('../../child-process/index.js')
    expect(spawnSync('mv', ['Readme', 'readme']).status).toBe(0)
    expect([fs.existsSync(`${APP}/d/Readme`), text(fs, `${APP}/d/readme`)]).toEqual([false, 'x'])
  })

  it('is asked for again by the other realms once a file comes out of the shim\'s own folder, as the bytes of a hard link do', async () => {
    disk = foldingDisk(kind)
    for (const folder of ['d', '.orivon-shim-links']) node.mkdirSync(join(disk.root, folder))
    node.writeFileSync(join(disk.root, 'd/Readme'), 'upper')
    node.writeFileSync(join(disk.root, '.orivon-shim-links/h1'), 'lower')
    const [page, worker] = await realms(kind, disk, true)
    const read = (path: string): string => new TextDecoder().decode(worker['readFile']!(path))
    expect(read('d/Readme')).toBe('upper')
    page['rename']!('.orivon-shim-links/h1', 'd/readme')
    expect([read('d/Readme'), read('d/readme')]).toEqual(['upper', 'lower'])
  })

  it('stays good for every name another realm did not change', async () => {
    disk = foldingDisk(kind)
    node.mkdirSync(join(disk.root, 'd/sub'), { recursive: true })
    const [page, worker] = await realms(kind, disk, true)
    disk.asked = []
    const from = performance.now()
    for (let nth = 0; nth < 60; nth++) {
      for (const [who, fs] of [['p', page], ['w', worker]] as const) {
        fs['writeFile']!(`d/${who}${String(nth)}`, new Uint8Array(1))
        fs['mkdir']!('d/sub', { recursive: true })
        fs['writeFile']!(`d/sub/${who}`, new Uint8Array(1))
      }
    }
    // The root, `d` and `d/sub`, once in each realm and once more for each two seconds a slow machine needs, after which a list is made again; and room for
    // two names that share a cell.
    const again = Math.floor((performance.now() - from) / 2000)
    expect(disk.asked.filter((each) => each.startsWith('readdir')).length).toBeLessThanOrEqual(10 + 6 * again)
  })

  it('a second file of one name, made by another program beside the one kept apart, does not come back when that name is removed', async () => {
    disk = foldingDisk(kind)
    const fs = await realm(kind, disk)
    fs.mkdirSync(`${APP}/d`)
    fs.writeFileSync(`${APP}/d/X`, 'upper')
    fs.writeFileSync(`${APP}/d/x`, 'lower')
    fs.unlinkSync(`${APP}/d/X`)
    node.writeFileSync(join(disk.root, 'd/x'), 'the page\'s')
    expect([names(fs, `${APP}/d`), text(fs, `${APP}/d/x`)]).toEqual([['x'], 'the page\'s'])
    fs.unlinkSync(`${APP}/d/x`)
    fs.writeFileSync(`${APP}/d/x`, 'anew')
    fs.unlinkSync(`${APP}/d/x`)
    expect(names(fs, `${APP}/d`)).toEqual([])
    fs.rmdirSync(`${APP}/d`)
  })

  it('a lock that another program takes and gives back all the time is never made beside itself', async () => {
    disk = foldingDisk(kind)
    node.mkdirSync(join(disk.root, 'd'))
    const lock = join(disk.root, 'd/turn.lock')
    // It is there at each call that would make it, and gone whenever the folder is listed.
    disk.before = (call, path) => {
      if ((call === 'open' || call === 'mkdir') && path.startsWith('d/turn')) node.writeFileSync(lock, 'another\'s')
      if (call === 'readdir' && path === 'd') node.rmSync(lock, { force: true })
    }
    const fs = await realm(kind, disk)
    const exists = { code: 'EEXIST' }
    expect(() => { fs.openSync(`${APP}/d/turn.lock`, 'wx') }).toThrow(expect.objectContaining(exists) as Error)
    expect(() => { fs.mkdirSync(`${APP}/d/turn.lock`) }).toThrow(expect.objectContaining(exists) as Error)
    await expect(fs.promises.open(`${APP}/d/turn.lock`, 'wx')).rejects.toMatchObject(exists)
    expect(node.readdirSync(join(disk.root, 'd'))).toEqual(['turn.lock'])
  })

  it('of two programs that rename one file at once, one has it and the other is told that it is gone', async () => {
    disk = foldingDisk(kind)
    const { root } = disk
    node.mkdirSync(join(root, 'd'))
    // As Windows does it, by a handle on the file: one that was opened before another rename follows the file to where that put it.
    const moving = new Set<{ at: string }>()
    const byHandle = async (from: string, to: string): Promise<void> => {
      if (!node.existsSync(join(root, from))) throw refusal('notFound')
      const file = { at: from }
      moving.add(file)
      await new Promise((resolve) => { setTimeout(resolve, 5) })
      const { at } = file
      node.renameSync(join(root, at), join(root, to))
      for (const each of moving) if (each.at === at) each.at = to
      moving.delete(file)
    }
    if (kind === 'windows') Object.assign(disk.orivon.fs, { rename: byHandle })
    const both = await realms(kind, disk, false)
    for (let turn = 0; turn < 5; turn++) {
      node.writeFileSync(join(root, 'd/turn.free'), 'x')
      const told = await Promise.all(both.map(async (fs, me) => await said(async () => { await fs['rename']!('d/turn.free', `d/turn.held${String(me)}`) })))
      expect([...told].sort()).toEqual(['done', 'notFound'])
      const holder = `turn.held${String(told.indexOf('done'))}`
      expect(node.readdirSync(join(root, 'd'))).toEqual([holder])
      node.rmSync(join(root, 'd', holder))
    }
  })

  it('a name the disk has for a file it lists under another alone is kept apart', async () => {
    disk = foldingDisk(kind)
    const fs = await realm(kind, disk)
    fs.mkdirSync(`${APP}/d`)
    disk.before = (call, path) => { if (call === 'open' && path === 'd/LONGNA~1.TXT') throw refusal('exists') }
    fs.writeFileSync(`${APP}/d/LONGNA~1.TXT`, 'its own')
    expect([names(fs, `${APP}/d`), text(fs, `${APP}/d/LONGNA~1.TXT`)]).toEqual([['LONGNA~1.TXT'], 'its own'])
    expect(node.readdirSync(join(disk.root, 'd'))).not.toContain('LONGNA~1.TXT')
  })

  it('a name of 200 to 255 bytes beside one it meets is kept apart or refused as too long, never lost', async () => {
    disk = foldingDisk(kind)
    const fs = await realm(kind, disk)
    fs.mkdirSync(`${APP}/d`)
    for (const [first, second] of [['N'.repeat(255), 'n'.repeat(255)], ['n'.repeat(200), 'N'.repeat(200)], ['\u00c9'.repeat(127), '\u00e9'.repeat(127)]] as const) {
      fs.writeFileSync(`${APP}/d/${first}`, 'first')
      const answers = [await said(() => { fs.writeFileSync(`${APP}/d/${second}`, 'second') }), await said(() => { fs.mkdirSync(`${APP}/d/${second}`) }), await said(() => { fs.renameSync(`${APP}/d/${first}`, `${APP}/d/${second}`) })]
      expect([['ENAMETOOLONG', 'ENAMETOOLONG', 'done'], ['done', 'EEXIST', 'done']]).toContainEqual(answers)
      expect(text(fs, `${APP}/d/${second}`)).toBe('first')
      fs.unlinkSync(`${APP}/d/${second}`)
    }
  })
})

it('a browser without a blocking channel reads a name it refuses under the one that is on the disk', async () => {
  disk = foldingDisk('windows')
  node.writeFileSync(join(disk.root, 'au\uf078.c'), 'x')
  vi.stubGlobal('navigator', { platform: PLATFORM.windows, locks: navigator.locks })
  const { orivon } = disk
  vi.stubGlobal('orivon', { fs: orivon.fs })
  const { appFs } = await import('../disk-names.js')
  expect(new TextDecoder().decode((appFs() as unknown as { readFileSync: (path: string) => Uint8Array }).readFileSync('aux.c'))).toBe('x')
})

describe('the calls themselves', () => {
  const missing = refusal('notFound')
  /** `orivon.fs` with these members, on Windows. */
  async function over (fs: Record<string, (...args: any[]) => unknown>): Promise<Record<string, (...args: any[]) => any>> {
    vi.resetModules()
    vi.stubGlobal('navigator', { platform: PLATFORM.windows, locks: navigator.locks })
    const { diskNames } = await import('../disk-names.js')
    return diskNames(fs, { blocking: true }) as Record<string, (...args: any[]) => any>
  }

  it('a folder past the bound on names is listed once, not at every call', async () => {
    const many = Array.from({ length: 250_000 }, (_, nth) => `f${String(nth)}`)
    let listings = 0
    const fs = await over({ readdir: (path: string) => { listings++; return path === '.' ? ['big'] : many }, stat: () => ({ size: 1, isFile: true, isDirectory: false, mtimeMs: 1 }) })
    for (let nth = 0; nth < 20; nth++) fs['stat']!(`big/f${String(nth)}`)
    expect(listings).toBe(2)
  })

  it('a folder made with those above it in what the person picked is one call of it, and nothing in the site\'s files', async () => {
    const made: string[] = []
    const fs = await over({ readdir: () => [], mkdir: (path: string) => { made.push(path) } })
    fs['mkdir']!('orivon/picked/1/a/b', { recursive: true })
    expect(made).toEqual(['orivon/picked/1/a/b'])
  })

  it('a folder made with those above it below a root that is not listed has the names given', async () => {
    const made: string[] = []
    const fs = await over({
      readdir: (path: string) => { if (path === '.') throw refusal('denied'); if (path !== 'd') throw missing; return ['Sub'] },
      stat: () => { throw missing },
      mkdir: (path: string) => { made.push(path) }
    })
    fs['mkdir']!('d/aux.c/x', { recursive: true })
    fs['mkdir']!('d/sub', { recursive: true })
    expect(made).toEqual(['d/au\uf078.c', 'd/au\uf078.c/x', 'd/sub\uf000'])
  })

  it('a disk that says of every folder that it is there ends the call', async () => {
    let left = 1000
    const fs = await over({ readdir: () => [], stat: () => { throw missing }, mkdir: () => { throw refusal(left-- > 0 ? 'exists' : 'endless') } })
    expect(() => fs['mkdir']!('a/b', { recursive: true })).toThrow(expect.objectContaining({ code: 'exists' }))
  })
})
