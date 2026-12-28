// What a call on a picked path must leave alone: what another program put in the person's folder, and the file a copy
// or a save is made from. Judged on a real folder, over the handles a dialog would give.

import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DirectoryHandle } from '../../../contracts/handles.js'
import { directoryHandle, fileHandle } from '../../../shim-electron/tests/support/disk-handles.js'
import { holdPickedDirectory, holdPickedFile } from '../../../shim-electron/picked-sync.js'
import { resolvePickedPath } from '../../../shim-electron/picked-paths.js'
import * as shim from '../fs.js'

const fs = shim as unknown as typeof import('node:fs')
const made: string[] = []
function folder (files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'picked-others-'))
  made.push(root)
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  return root
}
afterEach(() => { for (const root of made.splice(0)) rmSync(root, { recursive: true, force: true }) })

const report = vi.fn()
/** Waits for the changes a pick makes behind. */
async function settled (path: string): Promise<void> {
  const resolved = resolvePickedPath(path)
  if (resolved?.status !== 'pick') throw new Error('no pick')
  await (resolved.entry.handle as { stat: () => Promise<unknown> }).stat()
}
const disk = (root: string, name: string): string => readFileSync(join(root, name), 'utf8')

/** A pick's folder of a browser without `rmdir`. */
function withoutRmdir (root: string): DirectoryHandle {
  const { rmdir: _, ...rest } = directoryHandle(root)
  return rest as DirectoryHandle
}

describe.each([['with rmdir', directoryHandle], ['without rmdir', withoutRmdir]])('removing an empty folder of a pick (%s)', (_name, handle) => {
  it('takes a folder that is empty', async () => {
    const root = folder()
    mkdirSync(join(root, 'empty'))
    const picked = await holdPickedDirectory(handle(root), report)
    fs.rmdirSync(`${picked}/empty`)
    await settled(picked)
    expect(existsSync(join(root, 'empty'))).toBe(false)
  })

  it('leaves a folder another program has saved into since the pick, and says so', async () => {
    const root = folder()
    mkdirSync(join(root, 'empty'))
    const reported = vi.fn()
    const picked = await holdPickedDirectory(handle(root), reported)
    writeFileSync(join(root, 'empty', 'letter.txt'), 'dear')
    fs.rmdirSync(`${picked}/empty`)
    await settled(picked)
    expect(disk(root, 'empty/letter.txt')).toBe('dear')
    await vi.waitFor(() => { expect(reported).toHaveBeenCalled() })
  })
})

describe('a descriptor of a picked file', () => {
  it('is written before the file is renamed over another, as a save through a temporary file does', async () => {
    const root = folder({ 'settings.json': 'the old settings' })
    const picked = await holdPickedDirectory(directoryHandle(root), report)
    const fd = fs.openSync(`${picked}/settings.json.tmp`, 'w')
    fs.writeSync(fd, 'the new ')
    fs.writeSync(fd, 'settings')
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fs.renameSync(`${picked}/settings.json.tmp`, `${picked}/settings.json`)
    await settled(picked)
    expect(disk(root, 'settings.json')).toBe('the new settings')
    expect(existsSync(join(root, 'settings.json.tmp'))).toBe(false)
  })

  it('does not take the place of a good file where its write failed', async () => {
    const root = folder({ 'settings.json': 'the old settings' })
    const real = directoryHandle(root)
    const full = Object.assign(new Error('no space left'), { code: 'limit' })
    const reported = vi.fn()
    const picked = await holdPickedDirectory({ ...real, open: async (path: string, flags: string) => ({ ...await real.open(path, flags), write: async () => { throw full } }) }, reported)
    const fd = fs.openSync(`${picked}/settings.json.tmp`, 'w')
    fs.writeSync(fd, 'the new settings')
    fs.closeSync(fd)
    fs.renameSync(`${picked}/settings.json.tmp`, `${picked}/settings.json`)
    await settled(picked)
    expect(disk(root, 'settings.json')).toBe('the old settings')
    await vi.waitFor(() => { expect(reported).toHaveBeenCalledTimes(2) })
    expect(fs.readdirSync(picked).sort()).toEqual(['settings.json', 'settings.json.tmp'])
  })

  it('is written in the order asked, among whole-file writes of the same file', async () => {
    const root = folder({ 'log.txt': '' })
    const picked = await holdPickedDirectory(directoryHandle(root), report)
    const fd = fs.openSync(`${picked}/log.txt`, 'r+')
    fs.writeSync(fd, 'first', 0)
    const whole = (resolvePickedPath(picked) as { entry: { handle: DirectoryHandle } }).entry.handle.writeFile('log.txt', new TextEncoder().encode('second'))
    fs.writeSync(fd, 'third', 6)
    await whole
    await settled(picked)
    expect(disk(root, 'log.txt')).toBe('secondthird')
  })

  it('keeps an append and a write in a folder that is renamed afterwards', async () => {
    const root = folder({ 'old/log': 'one ' })
    const picked = await holdPickedDirectory(directoryHandle(root), report)
    fs.appendFileSync(`${picked}/old/log`, 'two')
    fs.renameSync(`${picked}/old`, `${picked}/new`)
    await settled(picked)
    expect(disk(root, 'new/log')).toBe('one two')
  })

  it.each([['a file of a folder', true], ['a picked file', false]])('adds to what another program wrote, not to what was held (%s)', async (_name, inFolder) => {
    const root = folder({ 'notes.txt': 'at pick,' })
    const picked = inFolder
      ? `${await holdPickedDirectory(directoryHandle(root), report)}/notes.txt`
      : await holdPickedFile(fileHandle(join(root, 'notes.txt')), 'notes.txt', report)
    appendFileSync(join(root, 'notes.txt'), 'by another program,')
    fs.appendFileSync(picked, 'by the app,')
    await settled(picked)
    expect(disk(root, 'notes.txt')).toBe('at pick,by another program,by the app,')
  })

  it('changes only the bytes it writes', async () => {
    const root = folder({ 'notes.txt': 'aaaa bbbb' })
    const picked = await holdPickedFile(fileHandle(join(root, 'notes.txt')), 'notes.txt', report)
    writeFileSync(join(root, 'notes.txt'), 'aaaa CCCC and more')
    const fd = fs.openSync(picked, 'r+')
    fs.writeSync(fd, 'zz', 0)
    fs.closeSync(fd)
    await settled(picked)
    expect(disk(root, 'notes.txt')).toBe('zzaa CCCC and more')
  })
})

describe('an open picked file', () => {
  const pickedFile = async (): Promise<{ root: string, path: string }> => {
    const root = folder({ 'log.txt': '' })
    return { root, path: await holdPickedFile(fileHandle(join(root, 'log.txt')), 'log.txt', report) }
  }

  it('keeps every one of the appends made together', async () => {
    const { root, path } = await pickedFile()
    await Promise.all(['one,', 'two,', 'three,'].map(async (line) => { await fs.promises.appendFile(path, line) }))
    expect(disk(root, 'log.txt').split(',').sort()).toEqual(['', 'one', 'three', 'two'])
  })

  it('opened to append puts a write with a position at the end', async () => {
    const { root, path } = await pickedFile()
    writeFileSync(join(root, 'log.txt'), 'first,')
    const file = await fs.promises.open(path, 'a')
    await file.write('second,', 0)
    await file.close()
    expect(disk(root, 'log.txt')).toBe('first,second,')
  })

  it('refuses a write on one opened to read, and a read on one opened to write', async () => {
    const { path } = await pickedFile()
    const reading = await fs.promises.open(path, 'r')
    await expect(reading.write('x')).rejects.toMatchObject({ code: 'EBADF' })
    await expect(reading.truncate(0)).rejects.toMatchObject({ code: 'EINVAL' })
    const writing = await fs.promises.open(path, 'w')
    await expect(writing.read(new Uint8Array(1), 0, 1, 0)).rejects.toMatchObject({ code: 'EBADF' })
    await reading.close()
    await writing.close()
  })
})
