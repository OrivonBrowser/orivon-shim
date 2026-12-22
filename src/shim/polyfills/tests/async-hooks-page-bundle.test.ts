// The classes of `async_hooks` as a page bundle has them, built by the shim's own esbuild plugin for the browser. A bundler renames a
// class whose body names its own class (`var X = class _X`), which no per-file transform of a unit test shows, so the names are read
// off the bundle and held to Node's.

import esbuild from 'esbuild'
import nodeHooks from 'node:async_hooks'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const RESULT = '__orivonAsyncHooksUnderTest'

type Hooks = typeof nodeHooks

/** `async_hooks` as the page's bundle has it, however an app names the module. */
async function pageBundle (): Promise<{ imported: Hooks, required: Hooks }> {
  const entry = [
    "import * as imported from 'node:async_hooks'",
    `globalThis.${RESULT} = { imported, required: require('async_hooks') }`
  ].join('\n')
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: REPO_ROOT, sourcefile: 'async-hooks-entry.js', loader: 'js' },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
    plugins: [orivonShimPlugin()],
    logLevel: 'silent'
  })
  const text = built.outputFiles[0]?.text
  if (text === undefined) throw new Error('esbuild wrote nothing for the async_hooks entry')
  // eslint-disable-next-line no-new-func -- runs the bundle the way a <script> tag would.
  new Function(text)()
  const reached = (globalThis as unknown as Record<string, { imported: Hooks, required: Hooks } | undefined>)[RESULT]
  if (reached === undefined) throw new Error('the bundle did not run to its end')
  return reached
}

describe('the classes of a bundled async_hooks are named as Node\'s are', () => {
  let bundled: Hooks
  beforeAll(async () => {
    const { imported, required } = await pageBundle()
    bundled = imported
    expect(required.AsyncResource).toBe(imported.AsyncResource)
  }, 60_000)

  it('names AsyncResource and AsyncLocalStorage as Node does', () => {
    expect(bundled.AsyncResource.name).toBe(nodeHooks.AsyncResource.name)
    expect(bundled.AsyncResource.name).toBe('AsyncResource')
    expect(bundled.AsyncLocalStorage.name).toBe(nodeHooks.AsyncLocalStorage.name)
    expect(bundled.AsyncLocalStorage.name).toBe('AsyncLocalStorage')
  })

  it('names the constructor of an instance, and of the resource a microtask is reported as', () => {
    expect(new bundled.AsyncResource('x').constructor.name).toBe('AsyncResource')
    expect(new bundled.AsyncLocalStorage().constructor.name).toBe('AsyncLocalStorage')
    const types: string[] = []
    const hook = bundled.createHook({ init (_id, type, _trigger, resource) { types.push(`${type} ${(resource as { constructor: { name: string } }).constructor.name}`) } }).enable()
    queueMicrotask(() => {})
    hook.disable()
    expect(types).toEqual(['Microtask AsyncResource'])
  })

  it('keeps the name through the bound function a static bind and a snapshot make', () => {
    const storage = new bundled.AsyncLocalStorage<number>()
    expect(storage.run(1, () => bundled.AsyncLocalStorage.snapshot())(() => storage.getStore())).toBe(1)
    expect(bundled.AsyncResource.bind(function named () {}).name).toBe(nodeHooks.AsyncResource.bind(function named () {}).name)
  })
})
