// `execSync`, `spawnSync` and `execFileSync` on a page's main thread, beside the `node` here on the same commands: the
// page spins while the synchronous helper runs the child (../sync-page.ts).

import { Buffer } from 'buffer'
import esbuild from 'esbuild'
import { execFileSync as nodeExecFileSync, execSync as nodeExecSync, spawnSync as nodeSpawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { shimEsbuildPlugin } from '../../tests/support/shim-esbuild-plugin.js'
import { openRunPage, type RunPage } from './support/page-run.js'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'

// A first call compiles what it loads, which a loaded machine takes seconds over.
vi.setConfig({ testTimeout: 30_000 })

let page: RunPage
let folder: string
let cp: typeof import('../index.js')
let stderr: string[]

/** The same files in the page's folder and in the folder Node runs in. */
function files (at: string): void {
  mkdirSync(join(at, 'sub'), { recursive: true })
  writeFileSync(join(at, 'a.txt'), 'pear\napple\n')
  writeFileSync(join(at, 'sub', 'b.txt'), 'inside\n')
  writeFileSync(join(at, 'big.txt'), 'x'.repeat(5 * 1024 * 1024))
}

beforeAll(async () => {
  page = await openRunPage()
  folder = mkdtempSync(join(tmpdir(), 'orivon-shim-beside-'))
  files(page.root)
  files(folder)
  const agent = await import('../../fs/sync-agent.js')
  agent.startSyncAgent(page.create, page.modules)
  await agent.syncAgentReady()
  cp = await import('../index.js')
  const own = (globalThis as unknown as { process: { stderr: { write: (chunk: unknown) => boolean } } }).process
  vi.spyOn(own.stderr, 'write').mockImplementation((chunk) => { stderr.push(String(Buffer.from(chunk as Uint8Array))); return true })
}, 60_000)

afterAll(async () => {
  vi.restoreAllMocks()
  await page?.close()
  rmSync(folder, { recursive: true, force: true })
})

interface Failure { message: string, status: number | null, signal: string | null, code?: string, stdout: unknown, stderr: unknown }

/** What a call answers or throws, in a form both sides can be compared in. */
function outcome (run: () => unknown): unknown {
  try {
    return { value: String(run()) }
  } catch (error) {
    const { message, status, signal, code, stdout, stderr: errors } = error as Failure
    return { message, status, signal, code, stdout: String(stdout), stderr: String(errors) }
  }
}

// Beside this machine's `/bin/sh` and utilities.
describe.runIf(HOST_IS_LINUX)('execSync beside Node', () => {
  const lines = [
    'echo hi', 'cat a.txt', 'cat a.txt | sort', 'printf "%s-%s" a b', 'cd sub && cat b.txt', 'echo $((2+3))', 'true',
    'echo out; echo err >&2', 'exit 3', 'echo part; exit 2', 'cat missing.txt', 'no-such-program'
  ]
  for (const line of lines) {
    it(line, ({ skip }) => {
      // `sh` words it otherwise where its search meets a folder this user may not look in.
      skip(line === 'no-such-program' && String(nodeSpawnSync('/bin/sh', ['-c', line]).stderr).includes('Permission denied'), 'the search path holds a folder this user cannot read')
      stderr = []
      const mine = outcome(() => cp.execSync(line, { encoding: 'utf8' }))
      const written: string[] = []
      const theirs = outcome(() => {
        const result = nodeSpawnSync('/bin/sh', ['-c', line], { cwd: folder, encoding: 'utf8' })
        written.push(result.stderr)
        return nodeExecSync(line, { cwd: folder, encoding: 'utf8', stdio: 'pipe' })
      })
      expect(mine).toEqual(theirs)
      expect(stderr.join('')).toBe(written.join(''))
    })
  }

  it('reads input, a cwd, an env and a Buffer answer', () => {
    expect(cp.execSync('tr a-z A-Z', { input: 'abc', encoding: 'utf8' })).toBe(nodeExecSync('tr a-z A-Z', { input: 'abc', encoding: 'utf8' }))
    expect(cp.execSync('cat b.txt', { cwd: 'sub', encoding: 'utf8' })).toBe('inside\n')
    expect(cp.execSync('echo $WHO', { env: { WHO: 'me' }, encoding: 'utf8' })).toBe('me\n')
    expect(Buffer.isBuffer(cp.execSync('echo x'))).toBe(true)
  })

  it('carries an answer past one reply in parts', () => {
    const answer = cp.execSync('cat big.txt', { maxBuffer: 16 * 1024 * 1024 })!
    expect(answer.length).toBe(5 * 1024 * 1024)
  })

  it('stops at maxBuffer with ENOBUFS, as Node does', () => {
    const mine = outcome(() => cp.execSync('cat big.txt', { maxBuffer: 1000 })) as Failure
    const theirs = outcome(() => nodeExecSync('cat big.txt', { cwd: folder, maxBuffer: 1000, stdio: 'pipe' })) as Failure
    expect(mine.code).toBe(theirs.code)
  })

  it('ends a child that runs past timeout with ETIMEDOUT and SIGTERM', () => {
    const mine = outcome(() => cp.execSync('sleep 30', { timeout: 200 })) as Failure
    const theirs = outcome(() => nodeExecSync('sleep 30', { timeout: 200, stdio: 'pipe' })) as Failure
    expect([mine.code, mine.signal, mine.status]).toEqual([theirs.code, theirs.signal, theirs.status])
  })

  it('refuses the arguments Node refuses, with its codes', () => {
    for (const bad of ['', 1, undefined]) {
      expect((outcome(() => cp.execSync(bad as string)) as Failure).code).toBe((outcome(() => nodeExecSync(bad as string)) as Failure).code)
    }
  })
})

describe.runIf(HOST_IS_LINUX)('spawnSync and execFileSync beside Node', () => {
  it('runs a utility with its arguments as they are', () => {
    expect(cp.execFileSync('echo', ['a  b', '$HOME'], { encoding: 'utf8' })).toBe(nodeExecFileSync('echo', ['a  b', '$HOME'], { encoding: 'utf8' }))
  })

  it('joins the arguments into the shell line under options.shell', () => {
    const args = ['one;', 'echo', 'two']
    expect(cp.spawnSync('echo', args, { shell: true, encoding: 'utf8' }).stdout).toBe(nodeSpawnSync('echo', args, { shell: true, encoding: 'utf8' }).stdout)
  })

  it('answers status, signal and both streams', () => {
    const mine = cp.spawnSync('sh', ['-c', 'echo o; echo e >&2; exit 4'], { encoding: 'utf8' })
    const theirs = nodeSpawnSync('sh', ['-c', 'echo o; echo e >&2; exit 4'], { encoding: 'utf8' })
    expect([mine.status, mine.signal, mine.stdout, mine.stderr, mine.output]).toEqual([theirs.status, theirs.signal, theirs.stdout, theirs.stderr, theirs.output])
  })

  it('writes to the page\'s streams with stdio inherit, and answers null', () => {
    stderr = []
    const result = cp.spawnSync('sh', ['-c', 'echo e >&2'], { stdio: 'inherit' })
    expect([result.stdout, result.stderr]).toEqual([null, null])
    expect(stderr.join('')).toBe('e\n')
  })

  it('reports a program that is not there as Node does', ({ skip }) => {
    const theirs = nodeSpawnSync('no-such-program', ['x'])
    // Node answers EACCES, not ENOENT, where its search meets a folder this user may not look in.
    skip((theirs.error as NodeJS.ErrnoException | undefined)?.code === 'EACCES', 'the search path holds a folder this user cannot read')
    const mine = cp.spawnSync('no-such-program', ['x'])
    expect(mine.error).toMatchObject({ code: theirs.error && (theirs.error as NodeJS.ErrnoException).code, syscall: (theirs.error as NodeJS.ErrnoException).syscall, spawnargs: ['x'] })
    expect([mine.status, mine.signal]).toEqual([theirs.status, theirs.signal])
  })
})

describe('the bundle of a program that names a synchronous child', () => {
  it('gets the module the helper loads beside it, and is told to list it', async () => {
    const out = mkdtempSync(join(tmpdir(), 'orivon-shim-bundle-'))
    try {
      writeFileSync(join(out, 'app.js'), "import { execSync } from 'child_process'\nexecSync('true')\n")
      const built = await esbuild.build({ entryPoints: [join(out, 'app.js')], outdir: join(out, 'dist'), bundle: true, format: 'esm', platform: 'browser', plugins: [shimEsbuildPlugin()], logLevel: 'silent' })
      expect(existsSync(join(out, 'dist', 'orivon-shim-sync-run.js'))).toBe(true)
      expect(built.warnings.map((warning) => warning.text).join('\n')).toContain('orivon-shim-sync-run.js')
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  }, 60_000)
})
