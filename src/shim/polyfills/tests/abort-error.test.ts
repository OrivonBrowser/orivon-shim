// The abort error `timers/promises` rejects with, in a bundle built the way an app's is: through the shim's esbuild
// plugin, without `keepNames`, beside an app's own class of the same name (node-fetch, p-retry and others define
// one). A bundler renames a class that collides, or one whose body names itself, and Node's reads `AbortError` in
// `err.constructor.name` and in the first line of `util.inspect(err)`. Node 24.11.1's own error is measured beside it.

import esbuild from 'esbuild'
import { fileURLToPath } from 'node:url'
import { setTimeout as nodeSleep } from 'node:timers/promises'
import { inspect as nodeInspect } from 'node:util'
import { beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const RESULT = '__orivonAbortErrorUnderTest'

interface Reached {
  readonly sleep: (ms: number, value: unknown, options: { signal: AbortSignal }) => Promise<unknown>
  readonly inspect: (value: unknown) => string
  readonly appError: new (message?: string) => Error
}

/** An app's entry: its own `AbortError` class, `timers/promises` and `util`, bundled with no `keepNames`. */
async function pageBundle (minify: boolean): Promise<Reached> {
  const entry = [
    "import { setTimeout as sleep } from 'timers/promises'",
    "import { inspect } from 'util'",
    'class AbortError extends Error { constructor (message) { super(message); this.name = "AbortError" } }',
    `globalThis.${RESULT} = { sleep, inspect, appError: AbortError }`
  ].join('\n')
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: REPO_ROOT, sourcefile: 'abort-error-entry.js', loader: 'js' },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
    minify,
    keepNames: false,
    plugins: [orivonShimPlugin()],
    logLevel: 'silent'
  })
  const text = built.outputFiles[0]?.text
  if (text === undefined) throw new Error('esbuild wrote nothing for the abort error entry')
  // eslint-disable-next-line no-new-func -- runs the bundle the way a <script> tag would.
  new Function(text)()
  const reached = (globalThis as unknown as Record<string, Reached | undefined>)[RESULT]
  if (reached === undefined) throw new Error('the bundle did not run to its end')
  return reached
}

async function rejection (sleep: Reached['sleep']): Promise<Error> {
  return await sleep(1, 1, { signal: AbortSignal.abort() }).then(() => { throw new Error('resolved') }, (error: Error) => error)
}

describe.each([
  ['unminified', false],
  ['minified, as the Worker runtime is', true]
])('the abort error in a %s bundle beside an app class of the same name', (_label, minify) => {
  let reached: Reached
  beforeAll(async () => { reached = await pageBundle(minify) }, 60_000)

  it('has Node\'s class name, and the app\'s own class keeps its name too', async () => {
    const theirs = await rejection(nodeSleep as unknown as Reached['sleep'])
    const mine = await rejection(reached.sleep)
    expect(theirs.constructor.name).toBe('AbortError')
    expect(mine.constructor.name).toBe('AbortError')
    expect(reached.appError).not.toBe(mine.constructor)
  })

  it('prints as AbortError in util.inspect, as Node\'s does', async () => {
    const theirs = await rejection(nodeSleep as unknown as Reached['sleep'])
    const mine = await rejection(reached.sleep)
    expect(nodeInspect(theirs).split('\n')[0]).toBe('AbortError: The operation was aborted')
    expect(reached.inspect(mine).split('\n')[0]).toBe('AbortError: The operation was aborted')
  })

  it('keeps the name a read-only configurable data property, as a class declaration makes it', async () => {
    const mine = await rejection(reached.sleep)
    const theirs = await rejection(nodeSleep as unknown as Reached['sleep'])
    expect(Object.getOwnPropertyDescriptor(mine.constructor, 'name')).toEqual(Object.getOwnPropertyDescriptor(theirs.constructor, 'name'))
  })
})
