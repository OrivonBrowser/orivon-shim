// The classes `worker_threads` exports keep Node's names, in the module the other shim tests import and in a page bundle
// built by the shim's own esbuild plugin, which renames a class whose name another module of the bundle holds.

import esbuild from 'esbuild'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'
import * as polyfill from '../worker-threads.js'

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const RESULT = '__orivonWorkerThreadsNames'
const NAMES = ['Worker', 'MessageChannel', 'MessagePort', 'BroadcastChannel'] as const

type Exported = Record<string, { readonly name: string } | undefined>

async function bundled (minify: boolean): Promise<Exported> {
  const built = await esbuild.build({
    stdin: {
      contents: `import * as wt from 'worker_threads'\nglobalThis.${RESULT} = wt`,
      resolveDir: REPO_ROOT,
      sourcefile: 'worker-threads-names-entry.js',
      loader: 'js'
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
    minify,
    plugins: [orivonShimPlugin()],
    logLevel: 'silent'
  })
  const text = built.outputFiles[0]?.text
  if (text === undefined) throw new Error('esbuild wrote nothing for the worker_threads entry')
  // eslint-disable-next-line no-new-func -- runs the bundle the way a <script> tag would.
  new Function(text)()
  const reached = (globalThis as unknown as Record<string, Exported | undefined>)[RESULT]
  if (reached === undefined) throw new Error('the bundle did not run to its end')
  return reached
}

describe('the names of the classes worker_threads exports, as Node\'s are', () => {
  it('are Node\'s in the module the shim tests import', () => {
    const exported = polyfill as unknown as Exported
    expect(NAMES.map((name) => exported[name]?.name)).toEqual([...NAMES])
  })

  it.each([false, true])('are Node\'s in a page bundle (minified: %s)', async (minify) => {
    const exported = await bundled(minify)
    expect(NAMES.map((name) => exported[name]?.name)).toEqual([...NAMES])
  }, 60_000)
})
