// Programs built with an earlier C library still run: built-before/README.md says which and what each one holds.

import esbuild from 'esbuild'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const at = (path: string): string => fileURLToPath(new URL(`built-before/${path}`, import.meta.url))

function program (name: string, build: string): Uint8Array<ArrayBuffer> {
  const built = JSON.parse(readFileSync(at(`${name}.generated.json`), 'utf8')) as Record<string, string>
  return new Uint8Array(inflateRawSync(Buffer.from(built[build] as string, 'base64')))
}

const CASES: ReadonlyArray<readonly [name: string, build: string, cases: readonly string[]]> = [
  ['files', 'exceptions', ['open', 'listing', 'times', 'position']],
  ['waiting', 'exceptions', ['pipe', 'epoll', 'epoll-posix', 'pair']],
  ['sockets', 'exceptions', ['stream', 'refused', 'options']],
  ['linux-programs', 'asyncify', ['killed', 'queue']],
  ['filetypes', 'exceptions', ['all']],
  ['casts-prepared', 'exceptions', ['all']]
]

describe('a program built with an earlier library', () => {
  it.each(CASES.flatMap(([name, build, cases]) => cases.map((what) => [name, what, build] as const)))('%s %s', async (name, what, build) => {
    // Those that open files do it in a folder of the site's.
    const files = name !== 'waiting' && name !== 'sockets' && name !== 'casts-prepared'
    const dir = files ? mkdtempSync(join(tmpdir(), 'orivon-wasix-built-before-')) : undefined
    if (dir !== undefined) mkdirSync(join(dir, 'work'))
    const result = await runProgram(program(name, build), {
      guestSource, args: [`${name}.wasm`, what], ...(dir === undefined ? {} : { dir }), ...(name === 'files' || name === 'filetypes' ? { cwd: '/work', net: false } : {})
    })
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
    expect(result.stdout).toBe(readFileSync(at(`expected/${name}-${what}.txt`), 'utf8'))
    expect(result.code).toBe(0)
  }, 30_000)
})
