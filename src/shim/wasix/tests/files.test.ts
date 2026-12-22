// Files and folders: each case of fixtures/files.c in a folder of its own. The expected text is what `wasmer run` prints
// for the same case over a real folder, except on the lines marked here, where Wasmer is wrong and Linux's answer is kept.

import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

const CASES = ['open', 'position', 'append', 'gone', 'names', 'listing', 'links', 'times', 'cwd', 'preopens', 'dirfd', 'devices']

let guestSource = ''
const made: string[] = []

beforeAll(async () => {
  guestSource = await buildGuest(await import('esbuild'))
})

afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function expected (name: string): string {
  return readFileSync(fileURLToPath(new URL(`fixtures/files-expected/${name}.txt`, import.meta.url)), 'utf8')
}

describe('WASIX files', () => {
  it.each(CASES)('%s', async (name) => {
    const dir = mkdtempSync(join(tmpdir(), 'orivon-wasix-files-'))
    made.push(dir)
    mkdirSync(join(dir, 'work'))
    const result = await runProgram(fixture('files'), { guestSource, dir, cwd: '/work', args: ['files.wasm', name], net: false })
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe(expected(name))
    expect(result.code).toBe(0)
  })
})
