// What a program asks about its own modules and of memory, on the host: tests/fixtures/linux-modules.c.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('a program and its modules', () => {
  it('traces addresses, lists the modules and finds the next definition', async () => {
    const result = await runProgram(fixture('linux-modules', 'dynamic'), { guestSource, files: { 'one.so': fixture('linux-modules', 'shared:one') }, args: ['linux-modules'] })
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe([
      'dladdr library: 1 twice', 'dladdr data: 1 shared_value', 'dladdr program: 1 in_main', 'dladdr heap: 0',
      'same address: 1', 'modules: 2', 'link map: 0 /one.so', 'next: 4', 'libc by name: 1', 'open by name: 1', ''
    ].join('\n'))
    expect(result.code).toBe(0)
  })
})

describe('a program that handles its own memory and stacks', () => {
  it('reserves, commits, moves and jumps as on Linux', async () => {
    const result = await runProgram(fixture('linux-modules'), { guestSource, args: ['linux-modules'] })
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe([
      'reserve: 1', 'commit: 0', 'fixed: 1', 'dontneed: 0 0', 'mremap: 1', 'locks: 0 0', 'sbrk: 1 1', 'mallinfo: 1',
      'context: 42', 'context: returned', 'longjmp: 3', 'siglongjmp restores: 1', ''
    ].join('\n'))
    expect(result.code).toBe(0)
  })
})
