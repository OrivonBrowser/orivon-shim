// The marker of a test file whose reference is Linux (support/linux-reference.ts) is honoured, and stays off the tests of
// building, which pass on every system.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import config from '../../../vitest.config.js'
import { LINUX_REFERENCE, leftOut, linuxReferenceTests } from './support/linux-reference.js'

const REPOSITORY = fileURLToPath(new URL('../../..', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'orivon-reference-'))
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

mkdirSync(join(root, 'src', 'deep'), { recursive: true })
mkdirSync(join(root, 'scripts'))
writeFileSync(join(root, 'src', 'deep', 'marked.test.ts'), `// What it tests.\r\n${LINUX_REFERENCE}\r\n`)
writeFileSync(join(root, 'src', 'quoting.test.ts'), `const marker = '${LINUX_REFERENCE}'\n`)
writeFileSync(join(root, 'src', 'helper.ts'), `${LINUX_REFERENCE}\n`)

describe('a test file whose reference is Linux', () => {
  it('is left out on macOS and Windows, and runs on Linux', () => {
    expect(leftOut(root, 'linux')).toEqual([])
    for (const platform of ['darwin', 'win32']) expect(leftOut(root, platform)).toEqual(['src/deep/marked.test.ts'])
  })

  it('is what the configuration of this run excludes', () => {
    expect(config.test?.exclude).toEqual(expect.arrayContaining(leftOut(REPOSITORY, process.platform)))
  })

  it('is no test of the build or of a script', () => {
    const marked = linuxReferenceTests(REPOSITORY)
    expect(marked.length).toBeGreaterThan(0)
    expect(marked.filter((path) => path.startsWith('src/shim/bundler/') || path.startsWith('scripts/'))).toEqual([])
  })
})
