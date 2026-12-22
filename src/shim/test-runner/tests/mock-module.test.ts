// `mock.module` beside Node's, over the same files: what an `import()` and a `require` give while a module is mocked,
// and after it is restored.

import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { compileImports } from '../../polyfills/module-hooks.js'
import Module from '../../polyfills/module.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { MockTracker } from '../mock.js'

const files: Record<string, string> = {
  'dep.mjs': 'export const a = 1; export default "real"',
  'dep.cjs': 'exports.a = 1',
  'user.mjs': "import d, { a } from './dep.mjs'; export default [d, a]"
}

const BODY = `async (mock, imp, req, at) => {
  const out = []
  const esm = mock.module(at('dep.mjs'), { namedExports: { a: 'mocked' }, defaultExport: 'fake' })
  const m = await imp(at('dep.mjs'))
  out.push([Object.keys(m), m.a, m.default], (await imp(at('user.mjs'))).default)
  try { mock.module(at('dep.mjs'), {}) } catch (e) { out.push(e.code) }
  esm.restore()
  out.push((await imp(at('dep.mjs'))).a)
  const cjs = mock.module(at('dep.cjs'), { namedExports: { a: 2, b: 3 } })
  out.push(req('./dep.cjs'))
  cjs.restore()
  out.push(req('./dep.cjs'))
  mock.module('node:path', { namedExports: { join: () => 'joined' } })
  out.push(req('node:path').join('a'), req('path').join('a'), (await imp('node:path')).join('a'))
  mock.restoreAll()
  out.push(req('node:path').join('a', 'b'))
  return out
}`

let disk: RealDiskFs
beforeAll(async () => {
  disk = await createRealDiskFs()
  ;(globalThis as { orivon?: Orivon }).orivon = disk.orivon
  mkdirSync(join(disk.root, 'm'), { recursive: true })
  for (const [name, content] of Object.entries(files)) writeFileSync(join(disk.root, 'm', name), content)
})
afterAll(() => {
  delete (globalThis as { orivon?: Orivon }).orivon
  rmSync(disk.root, { recursive: true, force: true })
})

describe('mock.module', () => {
  it('is not there without the flag, as in Node', () => {
    expect('module' in new MockTracker()).toBe(false)
  })

  // Node on Windows names the script's modules by other paths.
  it.skipIf(process.platform === 'win32')('beside Node', async () => {
    const script = join(disk.root, 'm', 'scenario.mjs')
    writeFileSync(script, `import { mock } from 'node:test'\nimport { createRequire } from 'node:module'\nconst at = (name) => new URL(name, import.meta.url).href\nconst out = await (${BODY})(mock, (s) => import(s), createRequire(import.meta.url), at)\nprocess.stdout.write(JSON.stringify(out))\n`)
    const node = execFileSync(process.execPath, ['--no-warnings', '--experimental-test-module-mocks', script], { encoding: 'utf8' })

    const host = globalThis.process as unknown as { execArgv: string[] }
    host.execArgv.push('--experimental-test-module-mocks')
    let shim: unknown
    try {
      const base = `${VIRTUAL_ROOT}/m`
      const imp = compileImports.from!(`${base}/scenario.mjs`)
      const req = (Module as unknown as { createRequire: (file: string) => unknown }).createRequire(`${base}/scenario.mjs`)
      const at = (name: string): string => new URL(name, `file://${base}/scenario.mjs`).href
      shim = await (new Function(`return ${BODY}`)() as (...args: unknown[]) => Promise<unknown>)(new MockTracker(), imp, req, at)
    } finally {
      host.execArgv.pop()
    }
    expect(JSON.parse(JSON.stringify(shim))).toEqual(JSON.parse(node))
  })
})
