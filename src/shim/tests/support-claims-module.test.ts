// The facts behind the support.json rows of `module` that say something a presence check cannot: where the shim's loader
// answers differently from Node's. Each case runs the shim's `Module` over the app's own fs and, beside it, Node's own
// `node:module` over the same files in a temporary folder, so a row is held to a measured difference. The module's own
// tests (polyfills/tests/module-*.test.ts) hold the rest. `_debug` is in support-claims-module-debug.test.ts, which sets
// `NODE_DEBUG` before anything loads.

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { SupportTable, SupportTableRow } from '../support-table.js'
import { moduleSides, thrown, type Side } from './support/module-sides.js'

const { both } = moduleSides()

/** The row of `module` that holds `member`. */
function rowOf (member: string): SupportTableRow | undefined {
  const table = JSON.parse(readFileSync(fileURLToPath(new URL('../support.json', import.meta.url)), 'utf8')) as SupportTable
  return table.modules.find((module) => module.runtime === 'node' && module.name === 'module')?.rows.find((row) => row.members.includes(member))
}

describe('module._preloadModules beside Node\'s', () => {
  const requests = ['inspector', 'node:test', 'node:sea', 'node:nonesuch', 'esmpkg']
  const tree = { 'node_modules/esmpkg/package.json': '{"name":"esmpkg","type":"module","main":"index.js"}', 'node_modules/esmpkg/index.js': 'export const x = 1' }

  /** What each request does when it is the only one preloaded, in a fresh Node whose working directory is `root`. */
  function nodeOutcomes (root: string): Record<string, unknown> {
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('./support-claims-module-preload-node.cjs', import.meta.url)), JSON.stringify(requests)], { cwd: root, encoding: 'utf8' })
    return JSON.parse(run.stdout) as Record<string, unknown>
  }

  it('loads inspector, node:test, node:sea and an ES module package in Node, and fails each here but node:sea', () => {
    const [shim, node] = both(tree)
    expect(nodeOutcomes(node.root)).toEqual({
      inspector: 'loaded',
      'node:test': 'loaded',
      'node:sea': 'loaded',
      'node:nonesuch': { name: 'Error', code: 'ERR_UNKNOWN_BUILTIN_MODULE' },
      esmpkg: 'loaded'
    })

    vi.spyOn(process, 'cwd').mockReturnValue(shim.root)
    const outcomes = Object.fromEntries(requests.map((request) => [request, thrown(() => shim.Module._preloadModules([request]))]))
    expect(outcomes).toMatchObject({
      // The package maps inspector and test, but a run-time require returns only a module the bundle imported, and those two register themselves when imported.
      inspector: { name: 'OrivonShimError' },
      'node:test': { name: 'OrivonShimError' },
      'node:sea': 'did not throw',
      'node:nonesuch': { name: 'OrivonShimError' },
      esmpkg: { name: 'SyntaxError' }
    })
  }, 60_000)

  it('has a row at different whose note names each of these differences', () => {
    const row = rowOf('_preloadModules')
    expect(row?.members).toEqual(['_preloadModules'])
    expect(row?.level).toBe('different')
    for (const word of ['inspector', 'node:test', 'ERR_UNKNOWN_BUILTIN_MODULE', '"type": "module"', 'SyntaxError']) expect(row?.note, word).toContain(word)
    expect(row?.note).toContain('`node:sea` loads, as in Node')
  })
})

describe('the stack frames of a loaded file beside Node\'s', () => {
  const frame = (side: Side): string => ((side.require('./f.js') as { stack: string }).stack.split('\n')[1] as string).trim()

  it('name the file by its file: URL and the function eval where Node names the path and <anonymous>, and count the wrapper head on line 1', () => {
    const [shim, node] = both({ 'f.js': 'exports.stack = new Error("e").stack\n' })
    // Node names the path as the host writes it: with a backslash on Windows.
    expect(frame(node)).toBe(`at Object.<anonymous> (${join(node.root, 'f.js')}:1:17)`)
    expect(shim.Module.wrapper[0]).toHaveLength(62)
    expect(frame(shim)).toBe(`at Object.eval (file://${shim.root}/f.js:1:${17 + 62})`)
  })

  it('have rows that say so: Module for the frame, findSourceMap for the column of a map lookup', () => {
    const module = rowOf('Module')
    expect(module?.level).toBe('different')
    for (const word of ['Module.wrapper', 'first line', '62 characters', '`file:` URL', '`eval`', '`<anonymous>`']) expect(module?.note, word).toContain(word)
    const maps = rowOf('findSourceMap')
    expect(maps?.level).toBe('different')
    for (const word of ['first line', '62 characters', '`file:` URL', 'findOrigin']) expect(maps?.note, word).toContain(word)
  })
})
