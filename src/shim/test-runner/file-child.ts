// The thread side of `run({ isolation: 'process' })`, Node's child process running one test file: it configures the
// runner as the command line of that child would, loads the file through the shim's module loader and posts the events
// of its tests, then its exit code, to the run that started it.

import { pathToFileURL } from '../polyfills/url.js'
import { serializeEvent, type FromFile } from './file-wire.js'
import { defaultHarness, setDefaultOptions } from './harness.js'
import { importFrom } from './load.js'
import type { TestRunnerOptions } from './options.js'

/** What `run()` hands the thread of one file. */
export interface FileRun {
  file: string
  cwd: string
  only: boolean
  testNamePatterns: RegExp[] | null
  testSkipPatterns: RegExp[] | null
  timeout: number | undefined
  argv: string[]
  execArgv: string[]
}

export interface FilePort { postMessage: (message: FromFile) => void }

export async function runTestFileInThread (run: FileRun, port: FilePort): Promise<void> {
  const host = globalThis.process as unknown as { env: Record<string, string>, argv: string[], execArgv: string[] }
  host.env.NODE_TEST_CONTEXT = 'child-v8'
  host.argv = [host.argv[0] as string, run.file, ...run.argv]
  host.execArgv.push(...run.execArgv)
  let code = 0
  const reporter = async function * (source: AsyncIterable<{ type: string, data: any }>): AsyncGenerator<string> {
    for await (const event of source) port.postMessage({ type: 'event', event: serializeEvent(event) })
  }
  const options: TestRunnerOptions = {
    commandLine: true,
    reporters: [{ reporter, destination: { write: () => true } }],
    entryFile: run.file,
    only: run.only,
    ...(run.testNamePatterns === null ? {} : { testNamePatterns: run.testNamePatterns }),
    ...(run.testSkipPatterns === null ? {} : { testSkipPatterns: run.testSkipPatterns }),
    ...(run.timeout === undefined ? {} : { timeout: run.timeout }),
    cwd: run.cwd,
    setExitCode: (value) => { code = value }
  }
  setDefaultOptions(options)
  try {
    await importFrom(pathToFileURL(run.file).href, run.cwd)
  } catch (error) {
    port.postMessage({ type: 'stderr', message: `${(error as Error)?.stack ?? String(error)}\n` })
    code = 1
  }
  if (defaultHarness.started()) await defaultHarness.finished()
  port.postMessage({ type: 'done', code })
}

// The thread's script (runner.ts) finds it here, after requiring `node:test`.
// orivon:locked-global -- a registered symbol the shim's own thread script reads, set once as the runner loads
Object.defineProperty(globalThis, Symbol.for('orivon.test.file'), { value: runTestFileInThread, configurable: true })
