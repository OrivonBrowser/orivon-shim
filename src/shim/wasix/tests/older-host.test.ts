// A program that uses nothing new runs on a host that has none of the functions `orivon_32v1` gained after `syscall`, and
// does not know the number that says which there are (fixtures/older-host.c).

import { readFile } from 'node:fs/promises'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fixture, type FixtureBuild } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

vi.mock('../kernel/calls/linux-own.js', () => ({ linuxOwn: {} }))

/** The guest of such a host: it answers no `preempt`, no `intl`, no `code_` one and nothing about the modules a program has loaded. */
const oldGuest = {
  name: 'older-host',
  setup (build: esbuild.PluginBuild) {
    build.onLoad({ filter: /guest[\\/]local[\\/]index\.ts$/ }, async ({ path }) => {
      const source = await readFile(path, 'utf8')
      const contents = source.replace(/^(\s*librariesFunctions, )modulesFunctions, (signalsFunctions), intlFunctions, preemptFunctions, codeFunctions$/m, '$1$2')
      if (contents === source) throw new Error('the list of the guest\'s functions is no longer what this test takes from')
      return { contents, loader: 'ts' }
    })
  }
}

let guestSource = ''
beforeAll(async () => {
  guestSource = await buildGuest({ build: async (options: esbuild.BuildOptions) => await esbuild.build({ ...options, plugins: [oldGuest] }) } as unknown as typeof esbuild)
})

describe('a program on a host that has none of the new functions', () => {
  it.each<[string, FixtureBuild, string]>([
    ['hello', 'exceptions', 'ok\n'],
    ['threads', 'exceptions', 'threads said 12\n'],
    ['hello', 'asyncify', 'ok\n'],
    ['threads', 'asyncify', 'threads said 12\n'],
    ['fork', 'asyncify', 'the child ended with 7\n'],
    ['hello', 'dynamic', 'ok\n'],
    ['threads', 'dynamic', 'threads said 12\n'],
    ['modules', 'dynamic', 'modules 0, main known 0, next found 0\n']
  ])('runs: %s, %s build', async (mode, build, printed) => {
    const result = await runProgram(fixture('older-host', build), { guestSource, args: ['older-host.wasm', mode] })
    expect(result).toMatchObject({ code: 0, stdout: printed })
    expect(result.stderr).not.toContain('which this host does not have')
  })
})
