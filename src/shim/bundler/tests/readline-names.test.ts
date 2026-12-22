// The functions and classes `readline` and `readline/promises` export keep Node's names in a bundle built through the plugin,
// which does not ask esbuild to keep names. `readline/promises` and `readline` each declare an `Interface` and a
// `createInterface`, and bundled into one file the second of each pair comes out as `Interface2` and `createInterface2`,
// so `name` and what `util.inspect` prints for an instance read wrong. One program is bundled and run in a fresh Node, beside
// the `node:` modules it can reach there, and every exported function and class is compared by name.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const PROGRAM = String.raw`
import readline from 'readline'
import * as readlineNamespace from 'readline'
import promises from 'readline/promises'
import * as promisesNamespace from 'readline/promises'
import { PassThrough } from 'stream'

const realUtil = process.getBuiltinModule('node:util')
const realReadline = process.getBuiltinModule('node:readline')
const realPromises = process.getBuiltinModule('node:readline/promises')
const realReadlineNamespace = await import('node:readline')
const realPromisesNamespace = await import('node:readline/promises')

/** The name of each exported function or class, by the export it is under. */
const names = (api) => Object.fromEntries(Object.keys(api).filter((key) => key !== 'default' && typeof api[key] === 'function').sort().map((key) => [key, api[key].name]))

/** The constructor names along an instance's prototype chain, up to Object. */
const chain = (value) => {
  const found = []
  for (let proto = Object.getPrototypeOf(value); proto !== null && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) found.push(proto.constructor.name)
  return found
}

/** What an interface made by a module's createInterface is called, and what Node's util.inspect starts its text with. */
const instance = (api) => {
  const rl = api.createInterface({ input: new PassThrough(), output: new PassThrough() })
  const printed = realUtil.inspect(rl, { depth: 0 })
  const answer = { name: rl.constructor.name, printed: printed.slice(0, printed.indexOf('{') + 1), chain: chain(rl), inheritsFromExported: rl instanceof api.Interface }
  rl.close()
  return answer
}

const report = (readlineApi, promisesApi, readlineNs, promisesNs) => ({
  readline: names(readlineApi),
  readlineNamespace: names(readlineNs),
  promises: names(promisesApi),
  promisesNamespace: names(promisesNs),
  nested: names(readlineApi.promises),
  readlineInstance: instance(readlineApi),
  promisesInstance: instance(promisesApi),
  promisesParent: Object.getPrototypeOf(promisesApi.Interface).name
})

console.log(JSON.stringify({
  shim: report(readline, promises, readlineNamespace, promisesNamespace),
  node: report(realReadline, realPromises, realReadlineNamespace, realPromisesNamespace)
}))
`

type Report = {
  readline: Record<string, string>
  readlineNamespace: Record<string, string>
  promises: Record<string, string>
  promisesNamespace: Record<string, string>
  nested: Record<string, string>
  readlineInstance: { name: string, printed: string, chain: string[], inheritsFromExported: boolean }
  promisesInstance: { name: string, printed: string, chain: string[], inheritsFromExported: boolean }
  promisesParent: string
}

let dir: string
let out: { shim: Report, node: Report }

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-readline-names-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  const built = await esbuild.build({
    entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))]
  })
  const bundle = join(dir, 'bundle.mjs')
  writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
  const run = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, maxBuffer: 1 << 24 })
  if (run.status !== 0) throw new Error(`the bundle failed: ${run.stderr.slice(0, 600)}`)
  out = JSON.parse(run.stdout) as typeof out
}, 120_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('readline and readline/promises in a bundle built without keepNames', () => {
  it('names every function and class they export as Node does, through the default export and the namespace', () => {
    // The sets are not empty: Node's own exports are the ones the comparison starts from.
    expect(out.node.readline).toEqual({
      Interface: 'Interface', clearLine: 'clearLine', clearScreenDown: 'clearScreenDown', createInterface: 'createInterface',
      cursorTo: 'cursorTo', emitKeypressEvents: 'emitKeypressEvents', moveCursor: 'moveCursor'
    })
    expect(out.node.promises).toEqual({ Interface: 'Interface', Readline: 'Readline', createInterface: 'createInterface' })
    for (const key of ['readline', 'readlineNamespace', 'promises', 'promisesNamespace', 'nested'] as const) {
      expect([key, out.shim[key]]).toEqual([key, out.node[key]])
    }
  })

  it('names the interface a module makes, and starts what util.inspect prints for it, as Node does', () => {
    expect(out.node.readlineInstance.name).toBe('Interface')
    expect(out.node.promisesInstance.name).toBe('Interface')
    expect(out.node.promisesInstance.printed).toBe('Interface {')
    for (const key of ['readlineInstance', 'promisesInstance'] as const) {
      expect([key, out.shim[key].name, out.shim[key].printed, out.shim[key].inheritsFromExported]).toEqual([key, 'Interface', 'Interface {', true])
    }
    expect(out.shim.promisesParent).toBe(out.node.promisesParent)
  })

  it('names every class an interface inherits from as Node does', () => {
    for (const key of ['readlineInstance', 'promisesInstance'] as const) {
      expect([key, out.shim[key].chain]).toEqual([key, out.node[key].chain])
    }
  })
})
