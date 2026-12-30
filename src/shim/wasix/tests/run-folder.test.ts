// What a test or `scripts/wasix-run.mjs` puts in a program's folder (support/executable.ts).

import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LINK_DIR, recordNameFor } from '../../fs/store-keys.js'
import { markPrograms } from './support/executable.js'
import { guestFile, NodeGuestWorker } from './support/run-program.js'

describe('the programs of a folder', () => {
  it('may be run by a link to them too, and a link to nothing is left', () => {
    const root = mkdtempSync(join(tmpdir(), 'orivon-wasix-run-'))
    try {
      writeFileSync(join(root, 'prog'), '#!/bin/sh\n')
      writeFileSync(join(root, 'text'), 'words\n')
      symlinkSync('prog', join(root, 'linked'))
      symlinkSync('gone', join(root, 'dangling'))
      symlinkSync('text', join(root, 'words'))
      markPrograms(root)
      const marked = (name: string): boolean => existsSync(join(root, LINK_DIR, recordNameFor(name)))
      expect(['prog', 'linked', 'text', 'words', 'dangling'].map(marked)).toEqual([true, true, false, false, false])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('passes by a link that loops, which the system refuses to follow', () => {
    const root = mkdtempSync(join(tmpdir(), 'orivon-wasix-run-'))
    try {
      symlinkSync('loop', join(root, 'loop'))
      writeFileSync(join(root, 'prog'), '#!/bin/sh\n')
      markPrograms(root)
      expect(existsSync(join(root, LINK_DIR, recordNameFor('prog')))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('records their modes in the folder alone, where a link stands in a record\'s place or in the store\'s', () => {
    const root = mkdtempSync(join(tmpdir(), 'orivon-wasix-run-'))
    const outside = mkdtempSync(join(tmpdir(), 'orivon-wasix-kept-'))
    try {
      writeFileSync(join(outside, 'kept'), 'kept')
      writeFileSync(join(root, 'prog'), '#!/bin/sh\n')
      mkdirSync(join(root, LINK_DIR))
      const record = join(root, LINK_DIR, recordNameFor('prog'))
      symlinkSync(join(outside, 'kept'), record)
      markPrograms(root)
      expect(readFileSync(join(outside, 'kept'), 'utf8')).toBe('kept')
      expect(lstatSync(record).isFile()).toBe(true)

      rmSync(join(root, LINK_DIR), { recursive: true })
      symlinkSync(outside, join(root, LINK_DIR), 'junction')
      expect(() => { markPrograms(root) }).toThrow(LINK_DIR)
      expect(readdirSync(outside)).toEqual(['kept'])
    } finally {
      for (const path of [root, outside]) rmSync(path, { recursive: true, force: true })
    }
  })

  // Root reads every folder, so there is nothing to refuse there.
  it.skipIf(process.getuid?.() === 0 || process.platform === 'win32')('passes by a folder that may not be read', () => {
    const root = mkdtempSync(join(tmpdir(), 'orivon-wasix-run-'))
    const closed = join(root, 'closed')
    try {
      mkdirSync(closed, { mode: 0o000 })
      expect(() => { markPrograms(root) }).not.toThrow()
    } finally {
      chmodSync(closed, 0o700)
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('the script a guest\'s Worker runs', () => {
  it('is in a folder this process made for itself, which nobody else writes in', () => {
    const file = guestFile('// a guest')
    expect(readFileSync(file, 'utf8')).toContain('// a guest')
    expect(dirname(dirname(file))).toBe(tmpdir())
    expect(basename(dirname(file))).not.toBe('orivon-wasix-guest')
    if (process.platform !== 'win32') expect(statSync(dirname(file)).mode & 0o077).toBe(0)
    expect(guestFile('// a guest')).toBe(file)
    expect(guestFile('// another')).not.toBe(file)
  })

  it('can be handed over as text, with no file at all', async () => {
    const worker = NodeGuestWorker.of('self.postMessage({ type: typeof self.postMessage })', false)
    const heard = await new Promise((resolve) => { worker.onmessage = ({ data }) => { resolve(data) } })
    worker.terminate()
    expect(heard).toEqual({ type: 'function' })
  })
})

describe('wasix-run --dir', () => {
  it('refuses a folder that is not there, and a file, before any program starts', () => {
    const script = join(dirname(fileURLToPath(import.meta.url)), '../../../../scripts/wasix-run.mjs')
    for (const dir of [join(tmpdir(), 'orivon-wasix-no-such-folder'), script]) {
      const { status, stderr } = spawnSync(process.execPath, [script, '--dir', dir, 'any.wasm'], { encoding: 'utf8' })
      expect([status, stderr]).toEqual([1, `wasix-run: --dir ${dir}: no such folder\n`])
    }
  })
})
