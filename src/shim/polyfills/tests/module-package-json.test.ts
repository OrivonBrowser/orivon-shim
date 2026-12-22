// `module.findPackageJSON` and `Module._nodeModulePaths`: the lookups of module-resolve-fixture.ts answered by Node 24 in a
// real folder and by the shim in the app's own fs, equal in answer, error and message; and the paths of `_nodeModulePaths`
// byte-equal to Node's on a corpus of folders.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { itBesideNode } from '../../tests/support/module-sides.js'
import { nodeModulePaths } from '../module-resolution.js'
import { PACKAGE_JSON_CASES, NODE_MODULE_PATH_CORPUS } from './module-resolve-fixture.js'
import { labelOf, nodeModule, Sides } from './module-resolve-harness.js'

describe.skipIf(process.platform === 'win32')('findPackageJSON against Node 24', () => {
  const sides = new Sides()
  beforeAll(() => { sides.open() })
  afterAll(() => { sides.close() })

  it.each(PACKAGE_JSON_CASES.map((lookup) => [labelOf(lookup), lookup] as const))('%s', (_label, lookup) => {
    expect(sides.onShim(lookup)).toEqual(sides.onNode(lookup))
  })

  it('refuses a call with no specifier and a base that is not a string or a URL, as Node does', () => {
    const shimFind = (sides.shimModule as unknown as { findPackageJSON: (...args: unknown[]) => unknown }).findPackageJSON
    for (const args of [[], [5], [undefined], [{}], ['pkg'], ['pkg', 'foo:bar'], ['./x', 5], ['./x', null], ['./x', {}]] as unknown[][]) {
      let expected: unknown
      let actual: unknown
      try { nodeModule.findPackageJSON(...args) } catch (error) { expected = { code: (error as { code?: string }).code, name: (error as Error).name, message: (error as Error).message } }
      try { shimFind(...args) } catch (error) { actual = { code: (error as { code?: string }).code, name: (error as Error).name, message: (error as Error).message } }
      expect(actual).toEqual(expected)
      expect(actual).toBeDefined()
    }
  })

  it('takes a URL object for the base and a URL object for the specifier', () => {
    const shimFind = (sides.shimModule as unknown as { findPackageJSON: (...args: unknown[]) => unknown }).findPackageJSON
    const nodeUrl = (text: string): URL => new URL(`file://${text}`)
    const nodeAnswer = nodeModule.findPackageJSON(nodeUrl(`${sides.diskRoot}/lib/a.js`), nodeUrl(`${sides.diskRoot}/main.js`))
    const shimAnswer = shimFind(nodeUrl('/orivon/app/lib/a.js'), nodeUrl('/orivon/app/main.js'))
    expect(String(shimAnswer).replace('/orivon/app', '<root>')).toBe(String(nodeAnswer).replace(sides.diskRoot, '<root>'))
    expect(shimFind('plain', nodeUrl('/orivon/app/main.js'))).toBe('/orivon/app/node_modules/plain/package.json')
  })

  it('has the length and name Node gives it', () => {
    const shimFind = (sides.shimModule as unknown as { findPackageJSON: (...args: unknown[]) => unknown }).findPackageJSON
    expect(shimFind.length).toBe(nodeModule.findPackageJSON.length)
    expect(shimFind.name).toBe(nodeModule.findPackageJSON.name)
  })
})

describe('_nodeModulePaths', () => {
  // Not on Windows, where Node's own answers are Windows paths, with a drive and backslashes (module-sides.ts, `itBesideNode`).
  itBesideNode.each(NODE_MODULE_PATH_CORPUS.map((from) => [JSON.stringify(from), from] as const))('%s', (_label, from) => {
    expect(nodeModulePaths(from)).toEqual(nodeModule._nodeModulePaths(from))
  })

  it('answers the virtual root by the folders above it, and the root itself by one', () => {
    expect(nodeModulePaths('/orivon/app/lib')).toEqual(['/orivon/app/lib/node_modules', '/orivon/app/node_modules', '/orivon/node_modules', '/node_modules'])
    expect(nodeModulePaths('/')).toEqual(['/node_modules'])
  })
})
