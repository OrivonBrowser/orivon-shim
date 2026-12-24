// What a test or `scripts/wasix-run.mjs` puts in a program's folder (support/executable.ts).

import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LINK_DIR, recordNameFor } from '../../fs/store-keys.js'
import { markPrograms } from './support/executable.js'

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
