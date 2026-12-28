// The runner a site serves for `node -e`, `-p`, stdin and a file of its folder,
// run by a real Node in the place of a forked child's Worker and held beside
// what `node` itself prints for the same arguments.

import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseNodeArguments } from '../node-program.js'

const RUNNER = pathToFileURL(join(import.meta.dirname, '../node-runner.js')).href
let dir: string

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'node-runner-'))
  await writeFile(join(dir, 'main.js'), 'const lib = require("./lib.js"); console.log(require.main === module, lib, process.argv.slice(2), __filename.endsWith("main.js"))')
  await writeFile(join(dir, 'lib.js'), '#!/usr/bin/env node\nmodule.exports = 42')
  await writeFile(join(dir, 'mod.mjs'), 'import os from "node:os"; console.log(typeof os.cpus)')
})

afterAll(async () => { await rm(dir, { recursive: true, force: true }) })

interface Ran { readonly stdout: string, readonly status: number | null, readonly stderr: string }

function run (file: string, args: readonly string[], input?: string): Ran {
  const result = spawnSync(file, args, { cwd: dir, encoding: 'utf8', ...(input === undefined ? {} : { input }) })
  return { stdout: result.stdout, stderr: result.stderr, status: result.status }
}

/** The runner for `node <args>`, as node-program.ts starts it: a child whose `argv[2]` says what to run. */
function runner (args: readonly string[], input?: string): Ran {
  const invocation = parseNodeArguments(args)
  const spec = { ...invocation, ...(invocation.script === undefined ? {} : { script: join(dir, invocation.script) }), execPath: process.execPath, ipc: false, origin: 'https://app.test' }
  const boot = `
    import { createRequire } from 'node:module'
    globalThis.require = createRequire(process.cwd() + '/boot.js')
    process.argv = [process.execPath, ${JSON.stringify(RUNNER)}, ${JSON.stringify(JSON.stringify(spec))}]
    await import(${JSON.stringify(RUNNER)})
  `
  return run(process.execPath, ['--input-type=module', '-e', boot], input)
}

describe('node -e, -p, stdin and a file, beside Node', () => {
  type Case = readonly [name: string, args: readonly string[], input?: string]
  const cases: readonly Case[] = [
    ['-e', ['-e', 'console.log(process.argv.length, process.argv.slice(1), typeof require, __filename)', 'a', '-b']],
    ['-p of a string', ['-p', '"s"']],
    ['-p of an object', ['-p', '({ a: 1 })']],
    ['-p with arguments', ['-p', 'process.argv.slice(1)', 'x', 'y']],
    ['--eval=', ['--eval=var v = 1; console.log(globalThis.v)']],
    ['-r', ['-r', './lib.js', '-e', 'console.log(1)']],
    ['stdin with a dash', ['-', 'x', 'y'], 'console.log(process.argv.slice(1))'],
    ['stdin with no script', [], 'console.log(6 * 7)'],
    ['a long program on stdin, not all ASCII', ['-'], `console.log('${'\u00e9'.repeat(200000)}'.split('\u00e9').length)`],
    ['a file with a require of its own', ['main.js', 'a', 'b']],
    ['a file named without its extension', ['main']],
    ['an ES module file', ['mod.mjs']],
    ['a module of --input-type', ['--input-type=module', '-e', 'import os from "node:os"; console.log(typeof os)']],
    ['--check of a good file', ['--check', 'main.js']]
  ]

  for (const [name, args, input] of cases) {
    it(name, () => {
      const node = run(process.execPath, args, input)
      const shim = runner(args, input)
      expect({ stdout: shim.stdout, status: shim.status }).toEqual({ stdout: node.stdout, status: node.status })
    })
  }

  it('fails a missing file and a thrown error with status 1 and Node\'s error', () => {
    for (const args of [['nothing.js'], ['-e', 'throw new Error("boom")']]) {
      const node = run(process.execPath, args)
      const shim = runner(args)
      expect(shim.status).toBe(node.status)
      expect(shim.stderr).toContain(args[0] === '-e' ? 'Error: boom' : 'Cannot find module')
    }
  })

  it('imports no module from another origin', () => {
    const shim = runner(['--import', 'https://other.test/x.mjs', '-e', 'console.log(1)'])
    expect({ status: shim.status, stdout: shim.stdout }).toEqual({ status: 1, stdout: '' })
    expect(shim.stderr).toContain('Cannot find module')
  })

  // The line ends as the host's.
  it.skipIf(process.platform === 'win32')('answers --version with the version Node answers', () => {
    expect(parseNodeArguments(['--version']).version).toBe(true)
    expect(execFileSync(process.execPath, ['-v'], { encoding: 'utf8' })).toBe(`${process.version}\n`)
  })
})
