// The files compiled ahead are taken only for the very source they were compiled from.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { compiledAhead, COMPILED_FOLDER, COMPILED_TABLE, sourceHash } from '../precompiled.js'

const root = mkdtempSync(join(tmpdir(), 'orivon-precompiled-'))
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

const sources = join(root, 'src')
const dist = join(root, 'dist')
mkdirSync(join(dist, COMPILED_FOLDER, 'a'), { recursive: true })
writeFileSync(join(dist, COMPILED_FOLDER, COMPILED_TABLE), JSON.stringify({ 'a/b.ts': sourceHash('const x: number = 1\n') }))
writeFileSync(join(dist, COMPILED_FOLDER, 'a', 'b.ts.compiled'), 'const x = 1\n')

describe('a file compiled ahead', () => {
  const read = compiledAhead(sources, dist)

  it('is answered for the source it was compiled from', () => {
    expect(read(join(sources, 'a', 'b.ts'), 'const x: number = 1\n')).toBe('const x = 1\n')
  })

  it('is not answered for a changed source, a file the table does not name, or with no dist/', () => {
    expect(read(join(sources, 'a', 'b.ts'), 'const x: number = 2\n')).toBeUndefined()
    expect(read(join(sources, 'a', 'c.ts'), 'const x: number = 1\n')).toBeUndefined()
    expect(compiledAhead(sources, join(root, 'none'))(join(sources, 'a', 'b.ts'), 'const x: number = 1\n')).toBeUndefined()
  })
})
