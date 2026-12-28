// The runtime script as a page given Node runs it (`isolated-node.ts`): bundled with the plugin, started by the agent's
// tag in a realm with no `process` and no `orivon`, and asked over its port. The modules are the shim's here, which the
// unit tests of the page (`src/shim-electron/tests/isolated-ipc.test.ts`) do not see.

import { fileURLToPath } from 'node:url'
import { MessageChannel as NodeChannel } from 'node:worker_threads'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { HELLO, ISOLATED_ATTRIBUTE, type AgentOptions, type FromFrame } from '../../../shim-electron/isolated-channel.js'
import { openPage, type HeldPage } from '../../../shim-electron/tests/support/held-page.js'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import { REPOSITORY_ROOT } from './installed-layout.js'

const ENTRY = fileURLToPath(new URL('../shared-runtime.ts', import.meta.url))

let script = ''
let frame: HeldPage | undefined
beforeAll(async () => {
  const built = await esbuild.build({ entryPoints: [ENTRY], absWorkingDir: REPOSITORY_ROOT, bundle: true, platform: 'browser', format: 'iife', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
  script = built.outputFiles[0]?.text ?? ''
}, 120_000)
afterAll(async () => { await frame?.close() })

describe('the runtime script in a page given Node', () => {
  it('gives it Node\'s globals and the modules that need no origin, from the shim', async () => {
    frame = await openPage({ html: '<!doctype html><html><head></head><body></body></html>', url: 'about:blank', inlineScripts: false })
    const view = frame.view
    const tag = view.document.createElement('script')
    tag.setAttribute(ISOLATED_ATTRIBUTE, JSON.stringify({ key: 'k', node: { env: { SET: '1' }, identity: { electron: '44.0.0', chrome: '146.0.0.0' } }, address: 'data:text/html,', policies: [], scripts: true } satisfies AgentOptions))
    let port: MessagePort | undefined
    class Channel { constructor () { const made = new NodeChannel(); made.port1.unref(); made.port2.unref(); return made } }
    Object.assign(view, { MessageChannel: Channel })
    // orivon:locked-global -- the document of a test DOM's page; configurable
    Object.defineProperty(view.document, 'currentScript', { configurable: true, get: () => tag })
    // orivon:locked-global -- the window of a test DOM's page, given the origin an isolated frame's has; configurable
    Object.defineProperty(view, 'origin', { configurable: true, value: 'null' })
    // orivon:locked-global -- the window of a test DOM's page; configurable
    Object.defineProperty(view, 'parent', { configurable: true, value: { postMessage: (data: Record<string, unknown>, _to: string, ports: readonly MessagePort[]) => { if (data[HELLO] === 'k') port = ports[0] } } })
    try { (view as unknown as { eval: (code: string) => void }).eval(script) } catch (error) { expect((error as Error).message).toBe('This page needs none of the Electron runtime.') }
    const answers = new Map<number, FromFrame>()
    port?.addEventListener('message', ({ data }: MessageEvent<FromFrame>) => { if (data.say === 'answer') answers.set(data.id, data) })
    port?.start()
    let id = 0
    const run = async (code: string): Promise<unknown> => {
      const asked = ++id
      port?.postMessage({ say: 'run', id: asked, code })
      while (!answers.has(asked)) await new Promise((resolve) => { setTimeout(resolve, 5) })
      const answer = answers.get(asked) as { value?: unknown, error?: unknown }
      if (answer.error !== undefined) throw answer.error
      return answer.value
    }
    expect(await run('[process.env.SET, process.type, process.versions.electron, typeof Buffer.from, global === window]')).toEqual(['1', 'renderer', '44.0.0', 'function', true])
    const names = ['assert', 'assert/strict', 'buffer', 'events', 'os', 'path', 'path/posix', 'path/win32', 'process', 'punycode', 'querystring', 'stream', 'stream/consumers', 'stream/promises', 'stream/web', 'string_decoder', 'sys', 'timers', 'timers/promises', 'url', 'util', 'util/types']
    expect(await run(`${JSON.stringify(names)}.filter((name) => require(name) === undefined || require('node:' + name) !== require(name))`)).toEqual([])
    expect(await run('require("path").join("a", "b") + " " + require("util").inspect(Buffer.from("hi")) + " " + require("os").platform()')).toBe('a/b <Buffer 68 69> linux')
    expect(await run('(() => { try { require("fs") } catch (error) { return error.api } })()')).toBe("require('fs')")
  })
})
