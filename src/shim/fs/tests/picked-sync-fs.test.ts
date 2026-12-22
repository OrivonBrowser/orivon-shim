// The synchronous `fs` calls on a picked file and folder, judged against Node: the same program runs on the shim over a
// pick of one copy of a folder, and on `node:fs` over another copy, and both must answer and leave the same.

import * as node from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { directoryHandle, fileHandle } from '../../../shim-electron/tests/support/disk-handles.js'
import { holdPickedDirectory, holdPickedFile, HOLD_LIMITS } from '../../../shim-electron/picked-sync.js'
import { resolvePickedPath } from '../../../shim-electron/picked-paths.js'
import * as shim from '../fs.js'

type Fs = typeof node

const made: string[] = []
function folder (): string {
  const root = node.mkdtempSync(join(tmpdir(), 'picked-sync-fs-'))
  made.push(root)
  node.writeFileSync(join(root, 'a.txt'), 'hello picked')
  node.mkdirSync(join(root, 'sub'))
  node.writeFileSync(join(root, 'sub', 'b.txt'), 'bee')
  return root
}
afterEach(() => { for (const root of made.splice(0)) node.rmSync(root, { recursive: true, force: true }) })

const report = vi.fn()
const fs = shim as unknown as Fs

/** Waits for the writes a pick makes behind. */
async function written (path: string): Promise<void> {
  const resolved = resolvePickedPath(path)
  if (resolved?.status !== 'pick') throw new Error('no pick')
  await (resolved.entry.handle as { stat: () => Promise<unknown> }).stat()
}

/** What is on disk under `root`, names and contents. */
function tree (root: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of (node.readdirSync(root, { recursive: true }) as string[]).sort()) {
    const at = join(root, name)
    out[name] = node.statSync(at).isDirectory() ? '<dir>' : node.readFileSync(at, 'utf8')
  }
  return out
}

function answer (run: () => unknown): unknown {
  try {
    return run() ?? 'undefined'
  } catch (error) {
    const { code, syscall } = error as { code?: string, syscall?: string }
    return { code, syscall }
  }
}

/** A stat's parts that a pick has. */
const shape = (stats: { size: number, isFile: () => boolean, isDirectory: () => boolean }): unknown =>
  [stats.isFile(), stats.isDirectory(), stats.isFile() ? stats.size : 0]

const PROGRAM: ReadonlyArray<readonly [string, (fs: Fs, root: string) => unknown]> = [
  ['read', (fs, r) => fs.readFileSync(`${r}/a.txt`, 'utf8')],
  ['read missing', (fs, r) => fs.readFileSync(`${r}/nope`)],
  ['read folder', (fs, r) => fs.readFileSync(`${r}/sub`)],
  ['exists', (fs, r) => [fs.existsSync(`${r}/a.txt`), fs.existsSync(`${r}/sub/b.txt`), fs.existsSync(`${r}/nope`)]],
  ['stat', (fs, r) => [shape(fs.statSync(`${r}/a.txt`)), shape(fs.statSync(`${r}/sub`)), shape(fs.lstatSync(`${r}/a.txt`))]],
  ['stat missing', (fs, r) => fs.statSync(`${r}/nope`)],
  ['stat missing, quiet', (fs, r) => fs.statSync(`${r}/nope`, { throwIfNoEntry: false })],
  ['lstat missing', (fs, r) => fs.lstatSync(`${r}/nope`)],
  ['access', (fs, r) => fs.accessSync(`${r}/a.txt`)],
  ['access missing', (fs, r) => fs.accessSync(`${r}/nope`)],
  ['readlink of a file', (fs, r) => fs.readlinkSync(`${r}/a.txt`)],
  ['readlink missing', (fs, r) => fs.readlinkSync(`${r}/nope`)],
  ['realpath missing', (fs, r) => fs.realpathSync(`${r}/nope`)],
  ['readdir', (fs, r) => (fs.readdirSync(r) as string[]).sort()],
  ['readdir types', (fs, r) => fs.readdirSync(r, { withFileTypes: true }).map((entry) => [entry.name, entry.isDirectory()]).sort()],
  ['readdir a file', (fs, r) => fs.readdirSync(`${r}/a.txt`)],
  ['opendir', (fs, r) => { const dir = fs.opendirSync(`${r}/sub`); const name = dir.readSync()?.name; dir.closeSync(); return name }],
  ['write new', (fs, r) => { fs.writeFileSync(`${r}/new.txt`, 'new'); return fs.readFileSync(`${r}/new.txt`, 'utf8') }],
  ['write over', (fs, r) => fs.writeFileSync(`${r}/a.txt`, 'short')],
  ['write wx on a file', (fs, r) => fs.writeFileSync(`${r}/a.txt`, 'x', { flag: 'wx' })],
  ['write into no folder', (fs, r) => fs.writeFileSync(`${r}/none/x`, 'x')],
  ['write a folder', (fs, r) => fs.writeFileSync(`${r}/sub`, 'x')],
  ['append', (fs, r) => { fs.appendFileSync(`${r}/a.txt`, '+1'); fs.appendFileSync(`${r}/a.txt`, '+2'); fs.appendFileSync(`${r}/log`, 'first'); return fs.readFileSync(`${r}/a.txt`, 'utf8') }],
  ['descriptor', (fs, r) => {
    const fd = fs.openSync(`${r}/fd.bin`, 'w+')
    fs.writeSync(fd, 'abcdef')
    fs.writeSync(fd, 'ZZ', 1)
    const out = Buffer.alloc(4)
    const count = fs.readSync(fd, out, 0, 4, 0)
    fs.ftruncateSync(fd, 5)
    const size = fs.fstatSync(fd).size
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    return [count, out.toString(), size, fs.readFileSync(`${r}/fd.bin`, 'utf8')]
  }],
  ['open missing', (fs, r) => fs.openSync(`${r}/nope`, 'r')],
  ['write to a read descriptor', (fs, r) => { const fd = fs.openSync(`${r}/a.txt`, 'r'); try { return fs.writeSync(fd, 'x') } finally { fs.closeSync(fd) } }],
  ['truncate', (fs, r) => { fs.truncateSync(`${r}/sub/b.txt`, 1); return fs.readFileSync(`${r}/sub/b.txt`, 'utf8') }],
  ['copy', (fs, r) => { fs.copyFileSync(`${r}/a.txt`, `${r}/copy.txt`); return fs.readFileSync(`${r}/copy.txt`, 'utf8') }],
  ['copy exclusive', (fs, r) => fs.copyFileSync(`${r}/a.txt`, `${r}/sub/b.txt`, fs.constants.COPYFILE_EXCL)],
  ['copy missing', (fs, r) => fs.copyFileSync(`${r}/nope`, `${r}/x`)],
  ['mkdir', (fs, r) => { fs.mkdirSync(`${r}/made`); fs.writeFileSync(`${r}/made/in.txt`, 'in'); return fs.existsSync(`${r}/made/in.txt`) }],
  ['mkdir existing', (fs, r) => fs.mkdirSync(`${r}/sub`)],
  ['mkdir existing, recursive', (fs, r) => fs.mkdirSync(`${r}/sub`, { recursive: true })],
  ['mkdir deep', (fs, r) => { const first = fs.mkdirSync(`${r}/d/e/f`, { recursive: true }); return String(first).slice(r.length) }],
  ['cp', (fs, r) => { fs.cpSync(`${r}/sub`, `${r}/sub2`, { recursive: true }); return fs.readFileSync(`${r}/sub2/b.txt`, 'utf8') }],
  ['rename', (fs, r) => { fs.renameSync(`${r}/copy.txt`, `${r}/moved.txt`); return [fs.existsSync(`${r}/copy.txt`), fs.existsSync(`${r}/moved.txt`)] }],
  ['rename missing', (fs, r) => fs.renameSync(`${r}/nope`, `${r}/x`)],
  ['unlink', (fs, r) => { fs.unlinkSync(`${r}/moved.txt`); return fs.existsSync(`${r}/moved.txt`) }],
  ['unlink missing', (fs, r) => fs.unlinkSync(`${r}/moved.txt`)],
  ['rmdir not empty', (fs, r) => fs.rmdirSync(`${r}/made`)],
  ['rm', (fs, r) => { fs.rmSync(`${r}/made`, { recursive: true }); return fs.existsSync(`${r}/made`) }],
  ['rm missing, forced', (fs, r) => fs.rmSync(`${r}/nope`, { force: true })]
]

describe('the synchronous calls on a picked folder', () => {
  // Beside Node on this machine's disk.
  it.skipIf(process.platform === 'win32')('answer as Node does, call by call, and leave the same files', async () => {
    const real = folder()
    const behind = folder()
    const picked = await holdPickedDirectory(directoryHandle(behind), report)
    for (const [name, run] of PROGRAM) {
      expect([name, answer(() => run(fs, picked))]).toEqual([name, answer(() => run(node, real))])
    }
    await written(picked)
    expect(tree(behind)).toEqual(tree(real))
    expect(report).not.toHaveBeenCalled()
  })
})

describe('the synchronous calls on a picked file', () => {
  it('read it, write it and copy it in and out of the pick', async () => {
    const root = folder()
    const picked = await holdPickedFile(fileHandle(join(root, 'a.txt')), 'a.txt', report)
    expect(fs.readFileSync(picked, 'utf8')).toBe('hello picked')
    expect(fs.statSync(picked).size).toBe(12)
    fs.writeFileSync(picked, 'one')
    fs.appendFileSync(picked, ' two')
    expect(fs.readFileSync(picked, 'utf8')).toBe('one two')
    await written(picked)
    expect(node.readFileSync(join(root, 'a.txt'), 'utf8')).toBe('one two')
  })

  it('keeps the pick a separate place: a rename out of it is EXDEV and it cannot be removed', async () => {
    const picked = await holdPickedFile(fileHandle(join(folder(), 'a.txt')), 'a.txt', report)
    const other = await holdPickedFile(fileHandle(join(folder(), 'a.txt')), 'a.txt', report)
    expect(() => fs.renameSync(picked, other)).toThrow(expect.objectContaining({ code: 'EXDEV' }))
    expect(() => fs.unlinkSync(picked)).toThrow(expect.objectContaining({ code: 'EACCES' }))
  })

  it('answers ENOSYS, naming the call, for a file too large to read ahead', async () => {
    const picked = await holdPickedFile(fileHandle(join(folder(), 'a.txt')), 'a.txt', report, { ...HOLD_LIMITS, fileBytes: 4 })
    for (const run of [() => fs.readFileSync(picked), () => fs.openSync(picked, 'r'), () => fs.appendFileSync(picked, 'x')]) {
      expect(run).toThrow(expect.objectContaining({ code: 'ENOSYS' }))
    }
    expect(fs.statSync(picked).size).toBe(12)
  })

  it('says a listed file is there, and answers EAGAIN to a read of it, until it has been read', async () => {
    const picked = await holdPickedDirectory(directoryHandle(folder()), report, HOLD_LIMITS, false)
    expect(fs.existsSync(`${picked}/a.txt`)).toBe(true)
    expect(fs.existsSync(`${picked}/nope`)).toBe(false)
    expect(() => fs.readFileSync(`${picked}/a.txt`)).toThrow(expect.objectContaining({ code: 'EAGAIN' }))
    await vi.waitFor(() => { expect(fs.readFileSync(`${picked}/a.txt`, 'utf8')).toBe('hello picked') })
  })

  it('throws the failure of a write made behind at the next write of the file', async () => {
    const failure = new Error('disk gone')
    const handle = fileHandle(join(folder(), 'a.txt'))
    const reported = vi.fn()
    const picked = await holdPickedFile({ ...handle, sync: async () => { throw failure } }, 'a.txt', reported)
    fs.appendFileSync(picked, 'x')
    await written(picked)
    await vi.waitFor(() => { expect(reported).toHaveBeenCalledWith(expect.any(String), failure) })
    expect(() => fs.writeFileSync(picked, 'y')).toThrow(failure)
  })
})

describe('a path from showSaveDialog', () => {
  it('is saved by writeFileSync, and a write that fails reaches the program as an uncaught error', async () => {
    const { createDialog } = await import('../../../shim-electron/dialog.js')
    const file = join(folder(), 'a.txt')
    let fail = false
    const web = {
      name: 'a.txt',
      getFile: async () => new File([node.readFileSync(file)], 'a.txt'),
      createWritable: async () => {
        let pending = new Uint8Array(node.readFileSync(file))
        return {
          write: async ({ position, data }: { position: number, data: Uint8Array }) => {
            const grown = new Uint8Array(Math.max(pending.length, position + data.length))
            grown.set(pending)
            grown.set(data, position)
            pending = grown
          },
          truncate: async (size: number) => { pending = pending.slice(0, size) },
          close: async () => {
            if (fail) throw new Error('quota')
            node.writeFileSync(file, pending)
          }
        }
      }
    }
    const dialog = createDialog({ fs: {} } as unknown as Pick<Orivon, 'fs'>, { saveFilePicker: () => async () => web, warn: () => {} })
    const { filePath } = await dialog.showSaveDialog({})
    fs.writeFileSync(filePath, 'saved')
    await written(filePath)
    expect(node.readFileSync(file, 'utf8')).toBe('saved')

    const raised: unknown[] = []
    // Node hands over the messages of the test runner by the same call, so every callback still runs, with its arguments and in its turn.
    const later = process.nextTick.bind(process)
    const nextTick = vi.spyOn(process, 'nextTick').mockImplementation(((callback: (...args: unknown[]) => void, ...args: unknown[]) => {
      later(() => { try { callback(...args) } catch (error) { raised.push(error) } })
    }) as typeof process.nextTick)
    try {
      fail = true
      fs.writeFileSync(filePath, 'lost')
      await vi.waitFor(() => { expect(raised).toHaveLength(1) })
    } finally {
      nextTick.mockRestore()
    }
  })
})

describe('a program that only asks what is there', () => {
  it.skipIf(process.platform === 'win32')('is answered at once from the names and stats of the whole picked folder, as Node answers, with no contents held', async () => {
    const root = folder()
    const picked = await holdPickedDirectory(directoryHandle(root), report, HOLD_LIMITS, 'names')
    const asked: Array<(on: Fs, r: string) => unknown> = [
      (on, r) => on.statSync(`${r}/sub/b.txt`).size,
      (on, r) => on.lstatSync(`${r}/sub`).isDirectory(),
      (on, r) => [on.existsSync(`${r}/sub/b.txt`), on.existsSync(`${r}/sub/nope`)],
      (on, r) => on.accessSync(`${r}/sub/b.txt`),
      (on, r) => (on.readdirSync(r, { recursive: true }) as string[]).sort(),
      (on, r) => on.readdirSync(r, { recursive: true, withFileTypes: true }).map((entry) => [entry.name, entry.parentPath.slice(r.length), entry.isDirectory()]).sort(),
      (on, r) => on.readdirSync(`${r}/sub`, { withFileTypes: true }).map((entry) => [entry.name, entry.isFile()]),
      (on, r) => { const dir = on.opendirSync(`${r}/sub`); const name = dir.readSync()?.name; dir.closeSync(); return name }
    ]
    for (const run of asked) expect(run(fs, picked)).toEqual(run(node, root))
    expect(() => fs.readFileSync(`${picked}/sub/b.txt`)).toThrow(expect.objectContaining({ code: 'EAGAIN' }))
    await vi.waitFor(() => { expect(fs.readFileSync(`${picked}/sub/b.txt`, 'utf8')).toBe('bee') })
  })

  it('gets that from the dialog, which reads names and stats for it and no more', async () => {
    const { createDialog } = await import('../../../shim-electron/dialog.js')
    const read = vi.fn()
    const handle = directoryHandle(folder())
    const orivon = { fs: { userSelected: async () => ({ ...handle, readFile: read }) } } as unknown as Pick<Orivon, 'fs'>
    const dialog = createDialog(orivon, { saveFilePicker: () => undefined, readsSync: () => false, looksSync: () => true, warn: () => {} })
    const { filePaths } = await dialog.showOpenDialog({ properties: ['openDirectory'] })
    expect(fs.statSync(`${filePaths[0]}/sub/b.txt`).size).toBe(3)
    expect(read).not.toHaveBeenCalled()
  })
})
