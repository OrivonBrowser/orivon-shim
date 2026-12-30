import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import fs from '../fs.js'
import { diskNames, diskPath, diskSegment, namedByDisk, programPath, programSegment } from '../disk-names.js'
import type { SyncOrivonFs } from '../sync-orivon.js'

/** What the store refuses on every system, and what a Windows disk refuses besides. */
const refused = (name: string): boolean => name.trim() === '' || name.includes('\\') || /^[a-zA-Z]:/.test(name) ||
  /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test((name.split('.')[0] as string).replace(/[ .]+$/, '').toUpperCase())
const refusedByWindows = (name: string): boolean => refused(name) || /[<>:"|?*\x00-\x1f]|[. ]$/.test(name)

const ALPHABET = ['a', 'u', 'X', 'c', 'o', 'n', '1', ':', '\\', '.', ' ', '\t', '?', '\uf000', '\uf078', '\uf05c', '\udcff', '\u3000', '\ud800']

function * segments (length: number): Generator<string> {
  if (length === 0) return
  for (const first of ALPHABET) {
    yield first
    for (const rest of segments(length - 1)) yield first + rest
  }
}

const ODD = ['aux.c', 'AUX', 'con', 'NUL.txt', 'com1', 'lpt9.tar.gz', 'con .h', 'a\\b', 'c:x', ' ', '  ', '\u3000', '\udcff\udcfe', 'x\uf05cy', '\uf000', '...aux', 'aux.', 'nul ']

describe('the disk names', () => {
  for (const windows of [false, true]) {
    it(`give every name one the store takes, and give it back${windows ? ' on Windows' : ''}`, () => {
      const takes = windows ? refusedByWindows : refused
      const wrong: string[] = []
      for (const name of [...segments(4), ...ODD]) {
        const disk = diskSegment(name, windows)
        const same = name === '.' || name === '..'
        if (programSegment(disk, windows) !== name || disk.includes('/') || (!same && (disk === '.' || disk === '..' || disk === '' || takes(disk))) || diskPath(name, windows) !== disk) wrong.push(JSON.stringify(name))
        if (wrong.length > 5) break
      }
      expect(wrong).toEqual([])
    })
  }

  it('packs a name of many bytes that are no text, which would not fit, and no other', () => {
    const raw = (length: number, from = 0): string => Array.from({ length }, (_, n) => String.fromCharCode(0xdc80 + ((from + n * 37) & 0x7f))).join('')
    const size = (name: string): number => new TextEncoder().encode(name).length
    for (const windows of [false, true]) {
      for (const name of [raw(86), raw(127), raw(165), raw(166), `${raw(99)}.txt`, `aux.${raw(90)}`, `a\\\uf041${raw(81)}\u4e00\u8dff\u8e00\u4dff${raw(41, 9)}`, `con.${raw(120)} `]) {
        const disk = diskSegment(name, windows)
        expect(size(disk)).toBeLessThanOrEqual(255)
        expect([programSegment(disk, windows), disk.startsWith('\uf000\u4dff'), windows ? refusedByWindows(disk) : refused(disk)]).toEqual([name, true, false])
      }
      // As it always was: what fits, what has no two such bytes together, and a name that only looks packed.
      expect(diskSegment(raw(85), windows)).toBe(raw(85).replace(/[^]/g, (one) => String.fromCharCode(one.charCodeAt(0) - 0xdc00 + 0xf000)))
      for (const name of ['\uf000\u4dff\u4e00', '\u4e00'.repeat(85), '\u4dff\u4e00']) expect(programSegment(diskSegment(name, windows), windows)).toBe(name)
      expect(programSegment('\uf000\u4dff\u4e00', windows)).toBe('\uf000\u4dff\u4e00')
    }
  })

  it('leaves an ordinary name as it is, and the ones only Windows refuses elsewhere', () => {
    for (const path of ['a', 'config', 'auxiliary.c', 'console', 'com10', 'a/.git/b c', '..', '.', 'a./b ', 'q?*<>|"', 'caf\u00e9', 'cafe\u0301', 'n\ne']) expect(diskPath(path, false)).toBe(path)
  })

  it('keeps a name that holds a moved character apart from the name it stands for', () => {
    expect(diskPath('a\\b', false)).toBe('a\uf05cb')
    expect(diskPath('a\uf05cb', false)).toBe('a\uf000\uf05cb')
    expect(diskPath('src/aux.c', false)).toBe('src/au\uf078.c')
  })

  it('never makes a step up, a separator or an empty segment', () => {
    for (const path of ['a\\..\\..\\b', '..\\x', 'c:\\x', '\\\\host\\share', 'x/.. /y', 'a/. ./b']) {
      for (const windows of [false, true]) {
        const disk = diskPath(path, windows)
        expect(disk.split('/')).toHaveLength(path.split('/').length)
        expect(disk.split('/').filter((each) => each === '..' || each === '.' || each === '')).toEqual([])
        expect(disk.startsWith('/') || disk.includes('\\')).toBe(false)
        expect(programPath(disk, windows)).toBe(path)
      }
    }
  })

  it('lists a disk name this rule did not make as it is', () => {
    expect(programSegment('icon\uf041', false)).toBe('icon\uf041')
  })
})

describe('orivon.fs under the program\'s names', () => {
  let disk: RealDiskFs | undefined
  afterEach(async () => { await disk?.cleanup() })

  it('takes what the store refuses, and lists it under its own name', async () => {
    disk = await createRealDiskFs()
    await expect(disk.orivon.fs.writeFile('aux.c', new Uint8Array(1))).rejects.toMatchObject({ code: 'denied' })
    const fs = diskNames(disk.orivon.fs)
    await fs.mkdir('con')
    await fs.writeFile('con/a\\b', new Uint8Array([7]))
    await fs.rename('con/a\\b', 'con/nul')
    expect(await fs.readdir('con')).toEqual(['nul'])
    expect([...await fs.readFile('con/nul')]).toEqual([7])
    expect((await disk.orivon.fs.readdir('co\uf06e'))).toEqual(['nu\uf06c'])
    await fs.rm('con', { recursive: true })
  })

  it('answers the page\'s blocking calls, whose paths a thread has turned already', async () => {
    disk = await createRealDiskFs()
    const page = namedByDisk(diskNames(disk.syncFs as unknown as SyncOrivonFs))
    page.mkdir('d')
    page.writeFile(`d/${diskPath('aux')}`, new Uint8Array([1]))
    expect(page.readdir('d')).toEqual([diskPath('aux')])
    expect([...page.readFile(`d/${diskPath('aux')}`)]).toEqual([1])
  })

  it('leaves a disk that ignores case to say so, which is how git finds out', async () => {
    const names: string[] = []
    const folded = { stat: async (path: string) => { if (!names.some((each) => each.toLowerCase() === path.toLowerCase())) throw new Error('none'); return path } }
    names.push(diskPath('.git/config'))
    await expect(diskNames(folded).stat('.git/CoNfIg')).resolves.toBe('.git/CoNfIg')
  })
})

describe('Node\'s fs over a store that refuses names', () => {
  let disk: RealDiskFs | undefined
  afterEach(async () => { vi.unstubAllGlobals(); await disk?.cleanup() })

  it('makes, links, lists and removes them under their own names', async () => {
    disk = await createRealDiskFs()
    vi.stubGlobal('orivon', disk.orivon)
    const p = fs.promises
    await p.mkdir('con')
    await p.writeFile('con/aux.c', 'one')
    await p.symlink('aux.c', 'con/c:x')
    await p.link('con/aux.c', 'con/a\\b')
    expect([...await p.readdir('con')].sort()).toEqual(['a\\b', 'aux.c', 'c:x'])
    expect(await p.readlink('con/c:x')).toBe('aux.c')
    expect(await p.readFile('con/c:x', 'utf8')).toBe('one')
    await p.rename('con/a\\b', 'con/nul')
    expect((await p.stat('con/nul')).size).toBe(3)
    await p.rm('con', { recursive: true })
    await expect(p.stat('con')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('gives the calls of a newer browser the disk\'s names, and a listing with kinds the program\'s', async () => {
    const asked: unknown[][] = []
    const keep = (name: string, answer?: unknown) => async (...args: unknown[]): Promise<unknown> => { asked.push([name, ...args]); return answer }
    const disk = diskSegment('aux.c', false)
    const named = diskNames({
      readdir: keep('readdir', [{ name: disk, isFile: true, isDirectory: false }]), rmdir: keep('rmdir'), utimes: keep('utimes'), chmod: keep('chmod')
    } as Record<string, (...args: unknown[]) => Promise<unknown>>)
    expect(await named['readdir']!('con', { kinds: true })).toEqual([{ name: 'aux.c', isFile: true, isDirectory: false }])
    await named['rmdir']!('con')
    await named['utimes']!('con/aux.c', { mtimeMs: 1 })
    await named['chmod']!('con/aux.c', 0o600)
    const con = diskSegment('con', false)
    expect(asked).toEqual([['readdir', con, { kinds: true }], ['rmdir', con], ['utimes', `${con}/${disk}`, { mtimeMs: 1 }], ['chmod', `${con}/${disk}`, 0o600]])
  })

  it('reads a name that is not UTF-8 from its bytes, and gives the bytes back', async () => {
    disk = await createRealDiskFs()
    vi.stubGlobal('orivon', disk.orivon)
    await fs.promises.mkdir('d')
    await fs.promises.writeFile(Buffer.from([0x64, 0x2f, 0x61, 0xff]), 'x')
    expect((await fs.promises.readdir('d', { encoding: 'buffer' })).map((name) => [...name as Uint8Array])).toEqual([[0x61, 0xff]])
  })
})
