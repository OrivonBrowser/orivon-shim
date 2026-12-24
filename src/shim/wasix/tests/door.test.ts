// The host call beside WASIX's (kernel/calls/linux.ts) as programs make it: built with threads, linked with and opening
// libraries, copied by fork (the asyncify build), and one that defines its own memory. And the table behind it.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { linuxFamily, linuxTable } from '../kernel/calls/linux.js'
import { E } from '../errno.js'
import type { Call } from '../kernel/types.js'
import { fixture, type FixtureBuild } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const ANSWER = `-${E.NOSYS} 1`

async function run (build: FixtureBuild, args: readonly string[] = []): Promise<RunResult> {
  // Where the needed library is looked for, and where the program opens it.
  const library = fixture('door', 'shared:lib')
  const files = { 'lib/lib.so': library, 'lib.so': library }
  return await runProgram(fixture('door', build), { guestSource, files, args: ['door', ...args] })
}

describe('a program that asks a number nothing answers', () => {
  it.each<[string, FixtureBuild, string[], string[]]>([
    ['with threads', 'exceptions', [], ['main', 'thread']],
    ['with asyncify, and a fork of it', 'asyncify', [], ['main', 'thread', 'forked']],
    ['linked with a library that asks', 'needs:lib', [], ['main', 'thread', 'needed']],
    ['that opens a library that asks', 'dynamic', ['open'], ['main', 'thread', 'opened']]
  ])('%s hears minus ENOSYS and is told once', async (_, build, args, who) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await run(build, args)
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe(who.map((name) => `${name}: ${ANSWER}\n`).join(''))
    expect(result.code).toBe(0)
    expect(warn.mock.calls.map(([line]) => line)).toEqual([expect.stringContaining('Linux call 100000')])
    warn.mockRestore()
  })

  it('that defines its own memory is answered too', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await runProgram(ownMemoryProgram(), { guestSource })
    expect(result.stderr).toBe('')
    expect(result.code).toBe(E.NOSYS)
    warn.mockRestore()
  })
})

describe('the table behind the call', () => {
  const call = {} as Call
  const ask = async (family: ReturnType<typeof linuxFamily>, number: number, a = 0n): Promise<unknown> =>
    await family.syscall?.(call, ...[number, a, 0n, 0n, 0n, 0n, 0n] as never[])

  it('hands the arguments to the part that answers the number, and its failure back as minus the errno', async () => {
    const family = linuxFamily([{ 1: (_, a) => Number(a) }, { 2: () => { throw new RangeError('past the memory') } }])
    expect(await ask(family, 1, 7n)).toBe(7)
    expect(await ask(family, 2)).toBe(-E.FAULT)
  })

  it('refuses two parts that answer one number', () => {
    expect(() => linuxTable([{ 25: () => 0 }, { 25: () => 0 }])).toThrow('Linux call 25')
  })
})

/** `_start`: `proc_exit(-orivon_32v1.syscall(100000, 0, 0, 0, 0, 0, 0))`, in a module that defines one page of memory. */
function ownMemoryProgram (): Uint8Array {
  const [I32, I64] = [0x7f, 0x7e]
  const name = (text: string): number[] => [text.length, ...new TextEncoder().encode(text)]
  const list = (...items: number[][]): number[] => [items.length, ...items.flat()]
  const section = (id: number, body: number[]): number[] => [id, body.length, ...body]
  const type = (parameters: number[], results: number[]): number[] => [0x60, parameters.length, ...parameters, results.length, ...results]
  const body = [
    0, 0x41, 0xa0, 0x8d, 0x06, ...Array.from({ length: 6 }, () => [0x42, 0]).flat(), // i32.const 100000, six i64.const 0
    0x10, 0, 0xa7, 0x41, 0x7f, 0x6c, 0x10, 1, 0x0b // call syscall, wrap, times -1, call proc_exit
  ]
  return Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, list(type([I32, I64, I64, I64, I64, I64, I64], [I64]), type([I32], []), type([], []))),
    ...section(2, list([...name('orivon_32v1'), ...name('syscall'), 0, 0], [...name('wasi_snapshot_preview1'), ...name('proc_exit'), 0, 1])),
    ...section(3, list([2])),
    ...section(5, list([0, 1])),
    ...section(7, list([...name('memory'), 2, 0], [...name('_start'), 0, 2])),
    ...section(10, list([body.length, ...body]))
  ])
}
