// The streams of `zlib.createZstdCompress` and `createZstdDecompress`, and the asynchronous one-shot functions, run as a
// bundled page runs them (the alias plugin gives the bundle the shim's own `buffer`, `stream` and `zlib`) and as Node
// runs them: what each emits, in what chunks, and in what order of events, must be the same. A unit test imports the
// shim beside Node's own stream package, whose Buffer is not the page's, so a stream cannot be proven that way.

import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { shimEsbuildPlugin } from '../../tests/support/shim-esbuild-plugin.js'
import { runStreamScenarios, type Run } from './support/scenarios.js'

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const SCENARIOS = fileURLToPath(new URL('./support/scenarios.ts', import.meta.url))
const node = createRequire(import.meta.url)('node:zlib')

type Results = Record<string, Run | string>
let expected: Results
let bundled: Results

/** The scenarios, bundled with the shim's `zlib`, run in this process as a page's script would run. */
async function runBundled (): Promise<Results> {
  const built = await esbuild.build({
    stdin: {
      contents: `import zlib from 'zlib'\nimport { runStreamScenarios } from ${JSON.stringify(SCENARIOS)}\nglobalThis.__ZSTD_RESULTS = runStreamScenarios(zlib)\n`,
      resolveDir: REPO_ROOT,
      sourcefile: 'zstd-streams-entry.ts',
      loader: 'ts'
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
    plugins: [shimEsbuildPlugin()],
    logLevel: 'silent'
  })
  const [output] = built.outputFiles
  if (output === undefined) throw new Error('esbuild produced no output for the zstd stream scenarios')
  const holder = globalThis as unknown as { __ZSTD_RESULTS?: Promise<Results> }
  delete holder.__ZSTD_RESULTS
  // eslint-disable-next-line no-new-func -- runs esbuild's own IIFE output, the way a <script> tag would.
  new Function(output.text)()
  if (holder.__ZSTD_RESULTS === undefined) throw new Error('the bundled scenarios set no result')
  return await holder.__ZSTD_RESULTS
}

/**
 * A run as a short, comparable record: the output as its length and digest. A stream destroyed from inside the
 * completion callback (`rejectGarbageAfterEnd`) orders `finish` and `end` against `error` and `close` as its stream
 * package does (the page's is readable-stream 3, Node's its own), so a run that ended so leaves those two events out.
 */
function digest (result: Run | string | undefined, key: string): unknown {
  if (typeof result === 'string') return result.length > 200 ? { length: result.length, sha1: createHash('sha1').update(result).digest('hex') } : result
  if (result === undefined) return undefined
  const failed = key === 'decompress with rejectGarbageAfterEnd'
  const events = failed ? result.events.filter((event) => event !== 'finish' && event !== 'end') : result.events
  return { bytes: result.output.length / 2, sha1: createHash('sha1').update(result.output).digest('hex'), chunks: result.chunks, events }
}

beforeAll(async () => {
  expected = await runStreamScenarios(node)
  bundled = await runBundled()
}, 120_000)

describe('zstd streams, as a bundled page runs them, do what Node\'s do', () => {
  it('runs every scenario', () => {
    expect(Object.keys(bundled)).toEqual(Object.keys(expected))
    expect(Object.keys(expected).length).toBeGreaterThan(60)
  })

  const labels = [
    'compress one write', 'compress two writes', 'compress a flush between writes', 'compress flush with each directive',
    'compress empty writes', 'compress no writes', 'compress many small writes',
    'decompress', 'reset', 'zstdCompress', 'zstdDecompress'
  ]
  for (const label of labels) {
    it(`${label}`, () => {
      const keys = Object.keys(expected).filter((key) => key.startsWith(label))
      expect(keys.length).toBeGreaterThan(0)
      for (const key of keys) expect({ key, result: digest(bundled[key], key) }).toEqual({ key, result: digest(expected[key], key) })
    })
  }

  it('reports a damaged stream through an error event with Node\'s code', () => {
    const garbage = expected['decompress garbage'] as Run
    expect(garbage.events[0]).toBe('error:ZSTD_error_prefix_unknown')
    expect((bundled['decompress garbage'] as Run).events).toEqual(garbage.events)
    const checksum = expected['decompress a damaged checksum'] as Run
    expect(checksum.events[0]).toBe('error:ZSTD_error_checksum_wrong')
  })

  it('flushes at a flush call: the bytes written so far arrive before the stream ends', () => {
    const flushed = bundled['compress a flush between writes {}'] as Run
    expect(flushed.chunks.length).toBeGreaterThanOrEqual(2)
    expect(flushed.events.indexOf('flushed')).toBeLessThan(flushed.events.indexOf('end'))
  })
})
