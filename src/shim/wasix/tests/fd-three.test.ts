// A kernel made with `ipc` gives its program a two-way stream at descriptor 3 (fixtures/fd-three.c): paths go on resolving
// in the folders, also where one of them has that number, the stream carries both ways with back-pressure, and each side
// ending is heard by the other.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import type { ProgramIpc } from '../kernel/ipc.js'
import { InputQueue } from '../kernel/input.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const program = fixture('fd-three', 'asyncify')
/** Built with an earlier library, which has the program's folders at 3 and on (built-before/README.md). */
const builtBefore = (name: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(inflateRawSync(Buffer.from((JSON.parse(readFileSync(fileURLToPath(new URL(`built-before/${name}.generated.json`, import.meta.url)), 'utf8')) as { asyncify: string }).asyncify, 'base64')))
const older = builtBefore('fd-three')
/** Built with the library between: it hides the folders, and reads Linux's file types without asking for them. */
const between = builtBefore('fd-three-types')

interface Running {
  readonly ipc: ProgramIpc
  readonly ended: Promise<RunResult>
  readonly stdin: InputQueue
}

async function start (what: string, bytes = program): Promise<Running> {
  const stdin = new InputQueue()
  let ended: Promise<RunResult> | undefined
  const ipc = await new Promise<ProgramIpc>((resolve, reject) => {
    ended = runProgram(bytes, {
      guestSource,
      ipc: true,
      stdin,
      args: ['/fd-three.wasm', what],
      files: { file: 'alpha\n', 'fd-three.wasm': bytes },
      onStart: (kernel) => { resolve(kernel.ipc as ProgramIpc) }
    })
    ended.catch(reject)
  })
  return { ipc, stdin, ended: ended as Promise<RunResult> }
}

async function readAll (ipc: ProgramIpc, slow = false): Promise<Buffer> {
  const parts: Uint8Array[] = []
  for (;;) {
    if (slow) await new Promise((resolve) => { setTimeout(resolve, 1) })
    const part = await ipc.read(1 << 16)
    if (part.length === 0) return Buffer.concat(parts)
    parts.push(part)
  }
}

const seen = (who: string): string[] => [`${who}: fd 3 O_RDWR, socket 1`, `${who}: open ok ok, stat ok ok, readdir 1 1`]

describe('the stream at descriptor 3', () => {
  it.each([
    ['close leaves nothing there', program, 'Bad file descriptor'],
    ['close leaves nothing there for a program that does not ask for the file types it reads', between, 'Bad file descriptor'],
    ['close gives the folder back to a program of the earlier library', older, 'Is a directory']
  ] as const)('leaves the folders theirs, in the program and in a child after fork and exec, and %s', async (_what, bytes, then) => {
    const { ipc, stdin, ended } = await start('around', bytes)
    expect((await readAll(ipc)).toString()).toBe('from the child;')
    stdin.push(new TextEncoder().encode('go'))
    stdin.end()
    expect((await ended).stdout.split('\n')).toEqual([
      ...seen('program'), ...seen('child'), 'child: wrote ok', 'child ended 0',
      'close 3: ok', `read 3: ${then}`, 'closed: open ok ok, stat ok ok, readdir 1 1',
      ''
    ])
  }, 30_000)

  it('carries 10 MB each way to a slow reader, holds the writer back meanwhile, and ends with the page\'s end', async () => {
    const { ipc, ended } = await start('echo')
    const sent = Buffer.alloc(10 * 1024 * 1024)
    for (let at = 0; at < sent.length; at += 4) sent.writeUInt32LE(at, at)
    let written = false
    const writing = ipc.write(sent).then(() => { written = true; ipc.end() })
    await new Promise((resolve) => { setTimeout(resolve, 200) })
    // Nobody reads yet, so no more than the two queues and the program's buffer have left.
    expect(written).toBe(false)
    const back = await readAll(ipc, true)
    await writing
    expect(back.equals(sent)).toBe(true)
    expect((await ended).stdout).toContain(`echoed ${String(sent.length)}\n`)
  }, 60_000)

  it('gives the page what the program wrote last, then the end, and refuses a write to a program that has ended', async () => {
    const { ipc, ended } = await start('leave')
    expect((await ended).code).toBe(7)
    expect((await readAll(ipc)).toString()).toBe('last words')
    await expect(ipc.write(new Uint8Array(1))).rejects.toMatchObject({ errno: 64 })
  }, 30_000)
})
