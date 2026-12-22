import { describe, expect, it } from 'vitest'
import { runInNewContext, createContext } from 'node:vm'
import { createLinker, resolveModule } from '../esm-link.js'
import { rewriteDynamicImports, transformModule } from '../../shim/polyfills/module-esm-transform.js'

const toolkit = { transform: transformModule, rewriteDynamicImports }

function linker (files: Record<string, string>): { load: (name: string) => Promise<Record<string, unknown>>, realm: Record<string, unknown> } {
  const realm = createContext({}) as Record<string, unknown>
  const made = createLinker(toolkit, {
    read: (url) => files[url.slice('https://a.test'.length)],
    evaluate: (code) => runInNewContext(code, realm)
  })
  return { load: async (name) => await made.import(name, 'https://a.test/'), realm }
}

describe('modules linked from source', () => {
  it('has live bindings, one instance per address, cycles, star exports and JSON', async () => {
    const { load, realm } = linker({
      '/main.js': 'import { count, bump } from "./a.js"; import * as all from "./star.js"; import data from "./d.json" with { type: "json" }; const before = count; bump(); export const out = [before, count, all.count, data.n, all.other()]',
      '/a.js': 'import { other } from "./b.js"; globalThis.runs = (globalThis.runs ?? 0) + 1; export let count = 0; export function bump () { count++ }',
      '/b.js': 'import { bump } from "./a.js"; export const other = () => typeof bump',
      '/star.js': 'export * from "./a.js"; export * from "./b.js"',
      '/d.json': '{"n":7}'
    })
    expect((await load('./main.js'))['out']).toEqual([0, 1, 1, 7, 'function'])
    await load('/a.js')
    expect(realm['runs']).toBe(1)
  })

  it('waits for a top-level await and resolves import() and import.meta from the module', async () => {
    const { load } = linker({
      '/x/main.js': 'const later = await import("./dep.js"); export const out = [later.value, import.meta.url, import.meta.resolve("../y.js")]',
      '/x/dep.js': 'export const value = await Promise.resolve(3)'
    })
    expect((await load('./x/main.js'))['out']).toEqual([3, 'https://a.test/x/main.js', 'https://a.test/y.js'])
  })

  it('fails as a page does for a missing name, a missing file and a bare name', async () => {
    const { load } = linker({ '/m.js': 'import { nope } from "./a.js"', '/a.js': 'export const yes = 1', '/bare.js': 'import "lodash"' })
    await expect(load('./m.js')).rejects.toThrow("does not provide an export named 'nope'")
    await expect(load('./none.js')).rejects.toThrow('Failed to fetch dynamically imported module: https://a.test/none.js')
    await expect(load('./bare.js')).rejects.toThrow('Failed to resolve module specifier "lodash"')
    expect(() => resolveModule('x', 'https://a.test/')).toThrow(TypeError)
  })
})
