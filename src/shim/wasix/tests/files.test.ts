// Files and folders: each case of fixtures/files.c in a folder of its own. The expected text is what `wasmer run` prints
// for the same case over a real folder, except on the lines marked here, where Wasmer is wrong and Linux's answer is kept:
// a descriptor not opened for what is asked of it answers EBADF, and a pointer outside the memory EFAULT.

import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

const CASES = ['open', 'position', 'append', 'gone', 'names', 'listing', 'links', 'times', 'cwd', 'preopens', 'dirfd', 'devices', 'shm']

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

/** Runs one case, or lists the folder, in `dir`. */
async function run (dir: string, name: string): Promise<string> {
  const result = await runProgram(fixture('files'), { guestSource, dir, cwd: '/work', args: ['files.wasm', name], net: false })
  expect(result.stderr).toBe('')
  return result.stdout
}

describe('WASIX files of this host alone', () => {
  it('lists at the root, which orivon.fs refuses to list, what earlier runs made there', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orivon-wasix-files-'))
    made.push(dir)
    const at = async (name: string): Promise<string> => (await runProgram(fixture('files'), {
      guestSource, dir, cwd: '/', args: ['files.wasm', name], net: false
    })).stdout
    await at('made')
    expect(await at('root')).toBe('ls .: ..:4 .:4 bin:4 dev:4 etc:4 kept-dir:4 kept.txt:8 new-name:8 orivon:4 proc:4 run:4 sys:4 tmp:4 usr:4 var:4\n')
  })

  it('keeps a hostile program inside the site\'s files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orivon-wasix-files-'))
    made.push(dir)
    mkdirSync(join(dir, 'work'))
    expect(await run(dir, 'hostile')).toBe(expected('hostile'))
  })
})
