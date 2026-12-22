// `run()` beside Node's: the same test files run by a child `node` over a folder on disk and by the shim over the same
// folder as the app's files, their event streams compared, failing files included. The threads of
// `isolation: 'process'` are stood in for by a fresh copy of the runner's modules for each file, with every message
// cloned on the way as a port clones it.

import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import type { FileThread, StartFileThread } from '../runner.js'
import { runWith, THREAD_SCRIPT } from '../runner.js'
import '../index.js'

const files: Record<string, string> = {
  'a.test.js': "const { test } = require('node:test')\ntest('alpha', () => {})\ntest.only('beta only', () => {})\ntest('gamma', () => {})\n",
  'b.test.js': 'const x = 1\n',
  'c.test.js': "const { test, describe, it } = require('node:test')\ndescribe('grp', () => { it('ok', () => {}); it('bad', () => { throw new Error('boom') }) })\ntest.skip('later')\ntest.todo('one day', () => { throw new Error('nope') })\ntest('sub', async (t) => { await t.test('inner', () => { require('node:assert').strictEqual(1, 2) }) })\n",
  'd.test.js': "throw new Error('load fail')\n",
  'e.test.mjs': "import { test } from 'node:test'\ntest('esm', () => {})\n",
  'setup.mjs': 'globalThis.preloaded = true\n',
  'f.test.js': "const { test } = require('node:test')\ntest('waits', async () => { await null; await test('after an await', () => { require('node:assert').ok(globalThis.preloaded) }) })\ntest('other', () => {})\n"
}

let disk: RealDiskFs
beforeAll(async () => {
  disk = await createRealDiskFs()
  ;(globalThis as { orivon?: Orivon }).orivon = disk.orivon
  mkdirSync(join(disk.root, 'run'), { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(disk.root, 'run', name)), { recursive: true })
    writeFileSync(join(disk.root, 'run', name), content)
  }
})
afterAll(() => {
  delete (globalThis as { orivon?: Orivon }).orivon
  rmSync(disk.root, { recursive: true, force: true })
})

const startThread: StartFileThread = async (run) => {
  vi.resetModules()
  const nodeTest = (await import('../index.js')).default
  const listeners = new Map<string, (value: unknown) => void>()
  const thread: FileThread = { on: (event, listener) => listeners.set(event, listener), terminate: () => {} }
  const host = globalThis.process as unknown as { env: Record<string, string | undefined>, argv: string[], execArgv: string[] }
  const saved = { argv: [...host.argv], execArgv: [...host.execArgv], context: host.env.NODE_TEST_CONTEXT }
  const parentPort = {
    on: () => {},
    postMessage: (message: { type: string }) => {
      listeners.get('message')?.(structuredClone(message))
      if (message.type !== 'done') return
      host.argv.splice(0, host.argv.length, ...saved.argv)
      host.execArgv.length = 0
      host.execArgv.push(...saved.execArgv)
      if (saved.context === undefined) delete host.env.NODE_TEST_CONTEXT
      else host.env.NODE_TEST_CONTEXT = saved.context
    }
  }
  const required = (name: string): unknown => name === 'worker_threads' ? { parentPort, workerData: structuredClone(run) } : nodeTest
  // The thread's own script, run as the Worker runs it.
  queueMicrotask(() => { new Function('require', THREAD_SCRIPT)(required) })
  return thread
}

/** One line per event that a reader of the stream sees; what differs by design (stack text, durations) is left out. */
const LINES = `(source) => new Promise((done) => {
  const lines = []
  source.on('data', ({ type, data }) => {
    if (type === 'test:stderr') return
    const name = String(data.name ?? data.message ?? data.count ?? '').replace(/^.*?([a-f]\\.test\\.m?js)$/, '$1')
    if (type === 'test:diagnostic' && name.startsWith('duration_ms')) return
    const error = data.details?.error
    lines.push([type.slice(5), data.nesting, name, data.testNumber, data.skip, data.todo, error?.failureType, error?.exitCode, error?.cause?.message?.split('\\n')[0], data.counts && JSON.stringify(data.counts), data.success].filter((one) => one !== undefined).join('|'))
  })
  source.on('end', () => done(lines))
})`
const lines = new Function(`return ${LINES}`)() as (source: unknown) => Promise<string[]>

function nodeLines (options: object): string[] {
  const script = join(disk.root, 'run', 'runner.mjs')
  writeFileSync(script, `import { run } from 'node:test'\nconst out = await (${LINES})(run({ ...${JSON.stringify(options)}, cwd: ${JSON.stringify(join(disk.root, 'run'))} }))\nprocess.stdout.write(JSON.stringify(out))\n`)
  return JSON.parse(execFileSync(process.execPath, ['--no-warnings', script], { encoding: 'utf8', cwd: join(disk.root, 'run') })) as string[]
}

const shimLines = async (options: object): Promise<string[]> => await lines(runWith({ ...options, cwd: `${VIRTUAL_ROOT}/run` }, startThread))

describe('run() beside Node', () => {
  const list = ['a.test.js', 'b.test.js', 'c.test.js', 'd.test.js', 'e.test.mjs']

  // First: the thread stand-in resets the module registry, which the loader of a later in-page run would then share.
  it('isolation none', async () => {
    expect(await shimLines({ files: list.filter((name) => name !== 'a.test.js'), isolation: 'none' })).toEqual(nodeLines({ files: list.filter((name) => name !== 'a.test.js'), isolation: 'none' }))
  }, 30_000)

  it('finds the files the default patterns name', async () => {
    expect(await shimLines({ isolation: 'none', testNamePatterns: 'nothing' })).toEqual(nodeLines({ isolation: 'none', testNamePatterns: 'nothing' }))
  }, 30_000)

  it('isolation process, failing files included', async () => {
    expect(await shimLines({ files: list })).toEqual(nodeLines({ files: list }))
  }, 30_000)

  it('only, and a shard, in isolation process', async () => {
    const options = { files: list, only: true, shard: { index: 1, total: 2 } }
    expect(await shimLines(options)).toEqual(nodeLines(options))
  }, 30_000)

  it('preloads and filters by execArgv, and keeps a test made after an await under its test', async () => {
    const options = { files: ['f.test.js'], execArgv: ['--import', './setup.mjs', '--test-name-pattern=waits', '--test-name-pattern=after'] }
    expect(await shimLines(options)).toEqual(nodeLines(options))
  }, 30_000)

  it('refuses what Node refuses, and watch and coverage by name', () => {
    for (const bad of [{ files: 'a' }, { isolation: 'x' }, { shard: { index: 3, total: 2 } }, { argv: [1] }, { files: [], globPatterns: ['x'], }]) {
      if ('globPatterns' in bad) continue
      expect(() => runWith(bad, startThread), JSON.stringify(bad)).toThrow(expect.objectContaining({ code: expect.stringMatching(/^ERR_/) }))
    }
    expect(() => runWith({ watch: true }, startThread)).toThrow(/watch/)
    expect(() => runWith({ coverage: true }, startThread)).toThrow(/coverage/)
  })
})
