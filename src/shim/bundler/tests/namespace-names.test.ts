// The names a module's namespace lists in a bundle that carries the modules are the names of Node's module, and none
// besides: an `import * as fs from 'fs'` holds `Object.keys` of what `fs` is in Node. A name a file of the shim exports
// for another file of the shim, or a list a generated file of stand-ins keeps, would be one an app sees and Node's module
// does not have. Node's names are node-builtin-exports.generated.json (the release CI runs), a name of the namespace that
// is not there is a leak, and one that stays is listed below with the reason, so a new one fails this test.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildAliasEntries } from '../../module-map.js'
import { NODE_BUILTIN_EXPORTS } from '../../node-builtin-exports.js'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import { REPOSITORY_ROOT } from './installed-layout.js'
import { runBundles } from './run-bundles.js'

const RUNTIME_ENTRY = fileURLToPath(new URL('../shared-runtime.ts', import.meta.url))

/** Every module of Node a program imports by a name of its own: the rows of the module map that name one, `node:`-prefixed ones counted once. */
const SPECIFIERS = [...new Set(buildAliasEntries().filter((entry) => entry.prefixOnly !== true).map((entry) => entry.specifier))].filter((specifier) => NODE_BUILTIN_EXPORTS.modules[specifier] !== undefined)

/**
 * The names a namespace lists that Node's module does not have, and why each stays. `connectTls` and `secureListener`
 * are what `https` and `https.Server` dial and listen through, and they sit in tls.ts beside the `TLSSocket` they make,
 * so a module of the shim imports them from it. The members of `process` are the named forwards to the global's
 * EventEmitter methods, which Node's `process` has by inheritance only: `import { on } from 'process'` is a syntax
 * error there, and works here. They stay for an app's `import { on } from 'process'` and `import * as p from 'process'`,
 * which an ES module of a bundle reads off the namespace; a `require('process')` is the global itself and needs none.
 */
const KNOWN: Readonly<Record<string, readonly string[]>> = {
  tls: ['connectTls', 'secureListener'],
  process: ['addListener', 'listenerCount', 'listeners', 'off', 'on', 'once', 'removeAllListeners', 'removeListener']
}

let dir = ''
let runtime = ''
beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-namespace-')))
  const built = await esbuild.build({ entryPoints: [RUNTIME_ENTRY], absWorkingDir: REPOSITORY_ROOT, bundle: true, platform: 'browser', format: 'iife', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
  runtime = built.outputFiles[0]?.text ?? ''
}, 120_000)
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

/** The names of the namespace of each module, as a bundle that carries the modules leaves them, with `default` taken out. */
async function namespaces (): Promise<Record<string, string[]>> {
  const source = [
    ...SPECIFIERS.map((specifier, at) => `import * as m${String(at)} from ${JSON.stringify(specifier)}`),
    `globalThis.out = { ${SPECIFIERS.map((specifier, at) => `${JSON.stringify(specifier)}: Object.keys(m${String(at)}).filter((name) => name !== 'default')`).join(', ')} }`
  ].join('\n')
  const root = join(dir, 'names')
  mkdirSync(dirname(join(root, 'main.js')), { recursive: true })
  writeFileSync(join(root, 'main.js'), source)
  const built = await esbuild.build({ entryPoints: [join(root, 'main.js')], absWorkingDir: root, bundle: true, platform: 'node', format: 'iife', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
  const ran = runBundles(dir, [{ text: runtime, format: 'iife' }, { text: built.outputFiles[0]?.text ?? '', format: 'iife' }], 'env')
  expect(ran.status, ran.stderr).toBe(0)
  return ran.out as Record<string, string[]>
}

describe('the names of a module\'s namespace', () => {
  it('are the names of Node\'s module and no others, but for the few listed with a reason', async () => {
    const listed = await namespaces()
    expect(Object.keys(listed)).toEqual(SPECIFIERS)
    expect(SPECIFIERS).toEqual(expect.arrayContaining(['fs', 'fs/promises', 'http', 'https', 'tls', 'net', 'dns', 'assert', 'diagnostics_channel', 'constants', 'process', 'readline', 'tty', 'http2', 'crypto']))
    const leaks: Record<string, string[]> = {}
    for (const specifier of SPECIFIERS) {
      const node = NODE_BUILTIN_EXPORTS.modules[specifier]
      const has = new Set([...(node?.functions ?? []), ...(node?.data ?? [])])
      const extra = (listed[specifier] ?? []).filter((name) => !has.has(name))
      if (extra.length > 0) leaks[specifier] = extra
    }
    expect(leaks, 'a name of a namespace that Node\'s module does not have: keep it out of what the module exports, or list it in KNOWN with its reason').toEqual(KNOWN)
  }, 120_000)
})
