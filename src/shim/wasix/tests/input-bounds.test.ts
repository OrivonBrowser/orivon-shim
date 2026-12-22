// The sizes and counts a program or a file names are bounded before anything is made for them, and a descriptor table
// that has closed takes no more files.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { MalformedModule, readModuleInfo } from '../module-info.js'
import { Gone } from '../kernel/call.js'
import { Descriptors } from '../kernel/descriptors.js'
import { E } from '../kernel/errno.js'
import type { OpenFile } from '../kernel/types.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const program = fixture('exec-and-end')
const run = async (args: string[]): Promise<RunResult> =>
  await runProgram(program, { guestSource, args: ['/exec-and-end.wasm', ...args], files: { 'exec-and-end.wasm': program } })

describe('sizes a program names', () => {
  it('are refused for a library path or name too long to search', async () => {
    const library = fixture('exec-and-end', 'dynamic')
    const result = await runProgram(library, { guestSource, args: ['/exec-and-end.wasm', 'long-library-path'], files: { 'exec-and-end.wasm': library } })
    const refused = 'failed to load module: a name or a library path is too long\n'
    expect(result.stdout).toBe(refused + refused)
  }, 30_000)

  it('are refused for the path of a spawn action', async () => {
    expect((await run(['long-action-path'])).stdout).toBe(`spawn ${E.NAMETOOLONG}\n`)
  })

  it('stop an environment from growing past what a program may be started with', async () => {
    const result = await run(['grow-env', '0'])
    expect(result).toMatchObject({ stdout: 'round 0\nround 1\nround 2\n', code: E['2BIG'] })
  }, 30_000)

  it('refuse a module with a longer list than an engine takes', () => {
    const count = 1_000_001
    const leb = (value: number): number[] => value < 128 ? [value] : [(value % 128) | 128, ...leb(Math.floor(value / 128))]
    const size = leb(count * 3 + leb(count).length)
    const head = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, ...size, ...leb(count)]
    const bytes = new Uint8Array(head.length + count * 3)
    bytes.set(head)
    for (let at = head.length; at < bytes.length; at += 3) bytes[at] = 0x60
    expect(() => readModuleInfo(bytes)).toThrow(MalformedModule)
  })

  it('leave no descriptor behind when a spawn fails after making pipes', async () => {
    expect((await run(['stdio-leak'])).stdout).toBe('free 0\n')
  })
})

describe('a descriptor table that has closed', () => {
  it('releases a file added to it and says its thread is gone', async () => {
    let released = 0
    const file = { release: () => { released++ } } as unknown as OpenFile
    const table = new Descriptors()
    await table.closeAll()
    expect(() => table.add(file)).toThrow(Gone)
    await expect(table.set(3, file)).rejects.toThrow(Gone)
    expect(released).toBe(2)
  })
})
