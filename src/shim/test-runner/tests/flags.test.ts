// The `--test-*` flags beside Node's: the same file run by a child `node` with the flags, and by a harness of the shim
// reading them from `process.execArgv` and `NODE_OPTIONS`, their tap reports compared.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { convertStringToRegExp, readTestFlags, splitNodeOptions } from '../flags.js'
import { createHarness } from '../harness.js'

let disk: RealDiskFs
beforeAll(async () => {
  disk = await createRealDiskFs()
  ;(globalThis as { orivon?: Orivon }).orivon = disk.orivon
})
afterAll(() => {
  delete (globalThis as { orivon?: Orivon }).orivon
  rmSync(disk.root, { recursive: true, force: true })
})

const BODY = `test('alpha', () => {})
test.only('beta one', () => {})
test('beta two', () => { throw new Error('x') })
describe('group', () => { it('alpha inner', () => {}); it.only('other', async () => { await new Promise((r) => setTimeout(r, 30)) }) })`

const scrub = (text: string): string => text.replace(/duration_ms:? .*/g, 'duration_ms').replace(/location: .*|at .*:\d+:\d+.*|stack:.*\n(\s{4,}.*\n)*/g, '').replace(/^\s*\n/gm, '')

async function both (name: string, execArgv: string[], nodeOptions = ''): Promise<void> {
  const file = join(disk.root, `${name}.test.cjs`)
  writeFileSync(file, `const { test, describe, it } = require('node:test')\n${BODY}\n`)
  const args = ['--test-reporter=tap', `--test-reporter-destination=${join(disk.root, `${name}.node.tap`)}`, ...execArgv]
  let status = 0
  try {
    execFileSync(process.execPath, [...args, file], { env: { ...process.env, NODE_OPTIONS: nodeOptions } })
  } catch (error) {
    status = (error as { status: number }).status
  }

  const host = globalThis.process as unknown as { execArgv: string[], env: Record<string, string | undefined> }
  const saved = [...host.execArgv]
  const savedOptions = host.env.NODE_OPTIONS
  host.execArgv.push('--test-reporter=tap', `--test-reporter-destination=${VIRTUAL_ROOT}/${name}.shim.tap`, ...execArgv)
  host.env.NODE_OPTIONS = nodeOptions
  const codes: number[] = []
  try {
    const harness = createHarness({ commandLine: true, processEvents: false, setExitCode: (code) => { codes.push(code) } })
    const api = new Function('test', 'describe', 'it', BODY) as (...args: unknown[]) => void
    api(harness.test, harness.describe, harness.it)
    await harness.finished()
  } finally {
    host.execArgv.length = 0
    host.execArgv.push(...saved)
    if (savedOptions === undefined) delete host.env.NODE_OPTIONS
    else host.env.NODE_OPTIONS = savedOptions
  }
  const shimFile = join(disk.root, `${name}.shim.tap`)
  await expect.poll(() => existsSync(shimFile) ? readFileSync(shimFile, 'utf8') : '').toMatch(/# duration_ms/)
  expect(scrub(readFileSync(shimFile, 'utf8'))).toBe(scrub(readFileSync(join(disk.root, `${name}.node.tap`), 'utf8')))
  expect(codes.length > 0 ? 1 : 0).toBe(status)
}

describe('the --test-* flags beside Node', () => {
  it('only', async () => { await both('only', ['--test-only']) }, 30_000)
  it('name and skip patterns, as a regexp and as text, from NODE_OPTIONS and the command line', async () => {
    await both('names', ['--test-name-pattern', '/ALPHA/i', '--test-skip-pattern=inner'], '--test-name-pattern="beta two"')
  }, 30_000)
  it('a timeout for every test', async () => { await both('timeout', ['--test-timeout=5']) }, 30_000)
  it('the flags Node refuses in NODE_OPTIONS are not read from it, and a concurrency is not one of a plain file', () => {
    const flags = readTestFlags({ env: { NODE_OPTIONS: '--test-timeout=1 --test-force-exit --test_only' }, execArgv: ['--test-concurrency', '4'] })
    expect(flags).toMatchObject({ timeout: 0, forceExit: false, only: true, concurrency: 4 })
    expect(readTestFlags({ execArgv: ['--test-only', '--no-test-only'] }).only).toBe(false)
  })

  it('splits NODE_OPTIONS as Node does', () => {
    expect(splitNodeOptions('  --a="b c"  --d="e\\"f" g\\h')).toEqual(['--a=b c', '--d=e"f', 'g\\h'])
    expect(convertStringToRegExp('/a.c/i', 'x')).toEqual(/a.c/i)
    expect(() => convertStringToRegExp('(', '--test-name-pattern')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }))
  })

  it('refuses reporters and destinations that do not pair', () => {
    const host = globalThis.process as unknown as { execArgv: string[] }
    host.execArgv.push('--test-reporter=tap', '--test-reporter=dot')
    try {
      expect(() => createHarness({ commandLine: true, processEvents: false }).root).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }))
    } finally {
      host.execArgv.splice(-2)
    }
  })

  it('the run waits for what is pending: a test declared by a later timer is part of it', async () => {
    let pending = 0
    const names: string[] = []
    const harness = createHarness({ processEvents: false, reporters: [], setExitCode: () => {}, activeResources: () => Array<string>(pending).fill('Timeout') })
    harness.reporter.on('data', (event: { type: string, data: { name: string } }) => { if (event.type === 'test:pass') names.push(event.data.name) })
    void harness.test('first', () => {
      pending++
      setTimeout(() => {
        pending--
        void harness.test('later', () => {})
      }, 40)
    })
    await harness.finished()
    expect(names).toEqual(['first', 'later'])
  })
})
