// `wasix-run.mjs` ends its program and takes its own folder with it when it is told to end or its parent goes, so that
// nothing it started stays behind holding a port.

import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { fixture } from '../../src/shim/wasix/tests/support/fixture.js'

const script = fileURLToPath(new URL('../wasix-run.mjs', import.meta.url))
let folder = ''
let program = ''
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'wasix-run-test-'))
  program = join(folder, 'program.wasm')
  writeFileSync(program, fixture('program'))
})
afterAll(() => { rmSync(folder, { recursive: true, force: true }) })
beforeEach(() => { for (const name of roots()) rmSync(join(folder, name), { recursive: true, force: true }) })

/** `echo` answers what it reads and waits for more: it runs until it is ended, as long as its input is open. */
const args = (): string[] => [script, program, 'echo']
const environment = (): NodeJS.ProcessEnv => ({ ...process.env, TMPDIR: folder })
const roots = (): string[] => readdirSync(folder).filter((name) => name.startsWith('orivon-wasix-root-'))

/** Resolves once the program has answered, so it is running. */
async function running (child: ChildProcess): Promise<void> {
  child.stdin?.write('x\n')
  await new Promise((resolve) => child.stdout?.once('data', resolve))
}

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch { return false }
}

describe.skipIf(process.platform === 'win32')('wasix-run', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)('ends its program and removes its folder on %s', async (signal) => {
    const child = spawn(process.execPath, args(), { env: environment(), stdio: ['pipe', 'pipe', 'inherit'] })
    await running(child)
    expect(roots()).toHaveLength(1)
    const ended = new Promise((resolve) => child.once('exit', (code, by) => resolve({ code, by })))
    child.kill(signal)
    expect(await ended).toEqual({ code: signal === 'SIGTERM' ? 143 : 130, by: null })
    expect(roots()).toEqual([])
  }, 60_000)

  it('ends when its parent goes', async () => {
    // Its input is a pipe it holds both ends of and its output a file: neither ends with the parent.
    const input = join(folder, 'input')
    const output = join(folder, 'output')
    execFileSync('mkfifo', [input])
    const parent = spawn(process.execPath, ['-e', `
      const fs = require('node:fs')
      const input = fs.openSync(${JSON.stringify(input)}, 'r+')
      fs.writeSync(input, 'x\\n')
      const child = require('node:child_process').spawn(process.execPath, ${JSON.stringify(args())}, { stdio: [input, fs.openSync(${JSON.stringify(output)}, 'w'), 'ignore'] })
      process.stdout.write(String(child.pid))
      setInterval(() => {}, 1000)
    `], { env: environment(), stdio: ['ignore', 'pipe', 'inherit'] })
    const pid = await new Promise<number>((resolve) => parent.stdout.once('data', (data) => resolve(Number(data))))
    try {
      await expect.poll(() => existsSync(output) && readFileSync(output, 'utf8'), { timeout: 30_000 }).toBe('x\n')
      parent.kill('SIGKILL')
      await expect.poll(() => alive(pid), { timeout: 15_000 }).toBe(false)
      expect(roots()).toEqual([])
    } finally {
      if (alive(pid)) process.kill(pid, 'SIGKILL')
    }
  }, 60_000)
})
