// `orivon.shimPackages` is the list of packages the shim stands on: a package of it gets the page's `browser` field and
// the shim's own bundling rules, and the installed-layout tests copy exactly those. A runtime dependency left off it is
// reached only through another package's dependencies, so dropping that package would silently take the rule away.

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { REPOSITORY_ROOT } from './installed-layout.js'

const manifest = JSON.parse(readFileSync(`${REPOSITORY_ROOT}package.json`, 'utf8')) as { dependencies: Record<string, string>, orivon: { shimPackages: string[] } }

describe('orivon.shimPackages in package.json', () => {
  it('names every runtime dependency, each once', () => {
    expect([...manifest.orivon.shimPackages].sort()).toEqual(Object.keys(manifest.dependencies).sort())
  })

  it('is in sorted order, so a new package has one place to go', () => {
    expect(manifest.orivon.shimPackages).toEqual([...manifest.orivon.shimPackages].sort())
  })
})
