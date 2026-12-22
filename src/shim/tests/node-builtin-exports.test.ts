// node-builtin-exports.generated.json is a snapshot, not a live probe: CI's
// `check` job runs the release it names (the last test holds the two
// together), but a developer's Node may be another, so this checks its SHAPE
// only and never diffs it against a fresh `require()`.
// Regenerate deliberately with ORIVON_WRITE_NODE_BUILTIN_EXPORTS=1 (a Node
// bump, or a new module-map.ts specifier).

import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { SHIM_MODULE_MAP } from '../module-map.js'

const GENERATED = fileURLToPath(new URL('../node-builtin-exports.generated.json', import.meta.url))

/** Every module-map.ts specifier with a real Node builtin behind it: a row the Electron module answers ('electron' and its other names) names a different package entirely. */
const NODE_SPECIFIERS = SHIM_MODULE_MAP.filter((entry) => entry.implementation?.startsWith('../shim-electron/') !== true).map((entry) => entry.specifier)

interface RawExports { nodeVersion: string, modules: Record<string, { functions: string[], data: string[] }> }

async function collectFreshExports (): Promise<RawExports> {
  const modules: RawExports['modules'] = {}
  for (const specifier of NODE_SPECIFIERS) {
    // require(), not import(): an ES namespace adds `default`, which no CommonJS consumer reads as a member.
    const mod = createRequire(import.meta.url)(`node:${specifier}`) as Record<string, unknown>
    const keys = Object.keys(mod).sort()
    modules[specifier] = {
      functions: keys.filter((key) => typeof mod[key] === 'function'),
      data: keys.filter((key) => typeof mod[key] !== 'function')
    }
  }
  return { nodeVersion: process.versions.node, modules }
}

it('node-builtin-exports.generated.json names every module-map.ts specifier, sorted and non-overlapping', async () => {
  if (process.env.ORIVON_WRITE_NODE_BUILTIN_EXPORTS === '1') {
    writeFileSync(GENERATED, `${JSON.stringify(await collectFreshExports(), null, 2)}\n`)
  }
  const onDisk = JSON.parse(readFileSync(GENERATED, 'utf8')) as RawExports
  expect(onDisk.nodeVersion).toMatch(/^\d+\.\d+\.\d+$/)
  expect(Object.keys(onDisk.modules).sort()).toEqual([...NODE_SPECIFIERS].sort())
  for (const specifier of NODE_SPECIFIERS) {
    const entry = onDisk.modules[specifier]
    if (entry === undefined) { expect.fail(`${specifier} is recorded`); continue }
    expect(entry.functions, `${specifier}.functions is sorted`).toEqual([...entry.functions].sort())
    expect(entry.data, `${specifier}.data is sorted`).toEqual([...entry.data].sort())
    const overlap = entry.functions.filter((name) => entry.data.includes(name))
    expect(overlap, `${specifier} names one member as both callable and data`).toEqual([])
  }
}, 30_000)

it('names the Node release CI\'s guards and unit tests run on, so the tests that compare the shim with Node\'s own answers compare with it', () => {
  const ci = readFileSync(fileURLToPath(new URL('../../../.github/workflows/ci.yml', import.meta.url)), 'utf8')
  const check = ci.slice(ci.indexOf('\n  check:'), ci.indexOf('\n  pack-smoke:'))
  const onDisk = JSON.parse(readFileSync(GENERATED, 'utf8')) as RawExports
  expect([...new Set(Array.from(check.matchAll(/node-version: '([^']+)'/g), match => match[1]))]).toEqual([onDisk.nodeVersion])
})
