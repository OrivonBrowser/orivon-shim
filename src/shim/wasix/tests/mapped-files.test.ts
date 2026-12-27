// A file mapped shared by a program whose C library keeps the mapping as a copy (fixtures/mapped-files.c): a read sees
// what was stored in it, and the file has it once the program is over. The expected text is what the source prints on Linux.

import esbuild from 'esbuild'
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const linux = (name: string): string => readFileSync(new URL(`fixtures/${name}.expected.txt`, import.meta.url), 'utf8')
// The library says once in each program that its mappings are copies.
const besides = (stderr: string): string[] => stderr.split('\n').filter((line) => line !== '' && !line.includes('is a copy here'))

describe('a file mapped shared and kept as a copy', () => {
  it('holds what the program stored, before msync and after it, after any end, and nothing else', async () => {
    const program = fixture('mapped-files')
    const result = await runProgram(program, { guestSource, files: { 'program.wasm': program, 'tmp/.keep': '' } })
    expect(result.stdout).toBe(linux('mapped-files'))
    expect(besides(result.stderr)).toEqual([])
  }, 60_000)

  it('is what Linux has after any calls, from one thread and from eight', async () => {
    const result = await runProgram(fixture('mapped-random'), { guestSource, files: {} })
    expect(result.stdout).toBe(linux('mapped-random'))
  }, 120_000)

  it('is followed for a program whose library does not say what it maps, but for what is stored after msync', async () => {
    const built = JSON.parse(readFileSync(new URL('built-before/mapped-files.generated.json', import.meta.url), 'utf8')) as { readonly exceptions: string }
    const program = new Uint8Array(inflateRawSync(Buffer.from(built.exceptions, 'base64')))
    const result = await runProgram(program, { guestSource, files: { 'program.wasm': program, 'tmp/.keep': '' } })
    // That library's calls for `msync` are those with which it gives a mapping back, so what is stored in the same pages
    // afterwards waits for the next `msync` or `munmap`, and is lost with a program that ends without.
    expect(linux('mapped-files')).toContain('synced: [after msync]')
    expect(result.stdout).toBe(linux('mapped-files').replace('synced: [after msync]', 'synced: [stored]'))
    expect(besides(result.stderr)).toEqual([])
  }, 60_000)

  it('is mapped at the same time by a program that shares memory, which sees what is stored', async () => {
    const result = await runProgram(fixture('mapped-files'), { guestSource, args: ['mapped-files', 'partner'], files: { 'partner.wasm': fixture('mapped-both'), 'tmp/.keep': '' } })
    expect(result.stdout).toBe([0, 1, 2].map((turn) => `the partner sees turn ${String(turn)}\nand leaves partner's\n`).join(''))
  }, 30_000)
})
