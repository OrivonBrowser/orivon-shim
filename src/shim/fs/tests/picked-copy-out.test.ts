// The app's own files copied into what the person picked: the copy answers as done once the bytes are there, whatever
// mode the source was made with.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createEntryDiskFs, type EntryDisk } from '../../tests/support/entry-disk-fs.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

let disk: EntryDisk | undefined
const made: string[] = []

async function load () {
  disk = await createEntryDiskFs()
  ;(globalThis as GlobalWithOrivon).orivon = disk.orivon
  const fs = await import('../fs.js')
  const { holdPickedDirectory, holdPickedFile } = await import('../../../shim-electron/picked-sync.js')
  const { directoryHandle, fileHandle } = await import('../../../shim-electron/tests/support/disk-handles.js')
  const root = mkdtempSync(join(tmpdir(), 'picked-out-'))
  made.push(root)
  writeFileSync(join(root, 'saved.txt'), 'an older and much longer content')
  return {
    fs,
    root,
    folder: await holdPickedDirectory(directoryHandle(root), vi.fn()),
    saved: await holdPickedFile(fileHandle(join(root, 'saved.txt')), 'saved.txt', vi.fn())
  }
}

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
  for (const root of made.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('the app\'s files copied out', () => {
  it('reports done for a file the app made with a mode of its own', async () => {
    const { fs, root, folder } = await load()
    await fs.promises.writeFile('key.pem', 'secret', { mode: 0o600 })
    await fs.promises.copyFile('key.pem', `${folder}/key.pem`)
    expect(readFileSync(join(root, 'key.pem'), 'utf8')).toBe('secret')
  })

  it('copies a folder into a picked one, and over a picked file', async () => {
    const { fs, root, folder, saved } = await load()
    await fs.promises.mkdir('out')
    await fs.promises.writeFile('out/a.txt', 'kept', { mode: 0o600 })
    await fs.promises.cp('out', folder, { recursive: true })
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('kept')
    await fs.promises.cp('out/a.txt', saved)
    expect(readFileSync(join(root, 'saved.txt'), 'utf8')).toBe('kept')
  })
})
