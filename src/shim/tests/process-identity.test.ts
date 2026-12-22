// process-identity.generated.json is a snapshot of what a fresh Node 24.11.1 on Linux x64 says about its own build:
// `process.release`, `versions`, `config`, `features`, `moduleLoadList` (a fresh CommonJS script's), the array behind
// `allowedNodeEnvironmentFlags` in Node's own order (268 entries, three of them repeated), `argv0` and `debugPort`. node-identity.ts hands it to
// installGlobals, so an app reads Node's description of itself whatever runs the page. Like node-builtin-exports.generated.json
// it is a snapshot, not a live probe: a developer's Node may be another release or another build, so the shape is held
// everywhere and the answers are compared with a fresh Node only where that Node is the release recorded, on Linux x64, built
// as the official releases are.
// Regenerate deliberately with ORIVON_WRITE_PROCESS_IDENTITY=1 (a Node bump).

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../globals.js'
import { nodeVersion } from '../node-builtin-exports.generated.json'
import { userInfo } from '../polyfills/os.js'

const GENERATED = fileURLToPath(new URL('../process-identity.generated.json', import.meta.url))

interface Recorded {
  nodeVersion: string
  argv0: string
  debugPort: number
  release: Record<string, string>
  versions: Record<string, string>
  config: { target_defaults: Record<string, unknown>, variables: Record<string, unknown> }
  features: Record<string, unknown>
  moduleLoadList: string[]
  allowedNodeEnvironmentFlags: string[]
}

/**
 * What a fresh Node says, read by a CommonJS script of its own so `moduleLoadList` is the list a program starts with and
 * `argv0` the name it was started by. The list is read before anything is written: writing to stdout loads more modules.
 */
function freshNode (): Recorded {
  const dir = mkdtempSync(join(tmpdir(), 'process-identity-'))
  try {
    const script = join(dir, 'read.cjs')
    writeFileSync(script, `
// The set's own array, which holds three flags twice: its \`size\` is the array's length and its iteration the array without repeats.
const flags = process.allowedNodeEnvironmentFlags
const internal = Object.getOwnPropertySymbols(flags).find((symbol) => symbol.description === 'internal properties')
const data = JSON.stringify({
  nodeVersion: process.versions.node,
  argv0: process.argv0,
  debugPort: process.debugPort,
  release: process.release,
  versions: process.versions,
  config: process.config,
  features: { ...process.features },
  moduleLoadList: process.moduleLoadList,
  allowedNodeEnvironmentFlags: flags[internal].array
})
process.stdout.write(data)
`)
    const run = spawnSync(process.execPath, [script], { argv0: 'node', encoding: 'utf8' })
    if (run.status !== 0) throw new Error(`reading Node's identity failed: ${run.stderr}`)
    return JSON.parse(run.stdout) as Recorded
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.env.ORIVON_WRITE_PROCESS_IDENTITY === '1') writeFileSync(GENERATED, `${JSON.stringify(freshNode(), null, 2)}\n`)
const recorded = JSON.parse(readFileSync(GENERATED, 'utf8')) as Recorded

/** Node's `process.versions` keys, in its order: `node` first, then the components alphabetically. */
const VERSION_KEYS = [
  'node', 'acorn', 'ada', 'amaro', 'ares', 'brotli', 'cjs_module_lexer', 'cldr', 'icu', 'llhttp', 'modules', 'napi', 'nbytes',
  'ncrypto', 'nghttp2', 'openssl', 'simdjson', 'simdutf', 'sqlite', 'tz', 'undici', 'unicode', 'uv', 'uvwasi', 'v8', 'zlib', 'zstd'
]

describe('process-identity.generated.json', () => {
  it('names the release the rest of the shim is measured against', () => {
    expect(recorded.nodeVersion).toBe(nodeVersion)
    expect(recorded.versions['node']).toBe(nodeVersion)
    expect(recorded.release['sourceUrl']).toContain(`v${nodeVersion}`)
  })

  it('has the shapes Node gives: 27 versions in Node\'s order, a four-key release, 101 config variables, 268 flags', () => {
    expect(Object.keys(recorded.versions)).toEqual(VERSION_KEYS)
    expect(Object.keys(recorded.release)).toEqual(['name', 'lts', 'sourceUrl', 'headersUrl'])
    expect(recorded.release['name']).toBe('node')
    expect(Object.keys(recorded.config)).toEqual(['target_defaults', 'variables'])
    expect(Object.keys(recorded.config.variables)).toHaveLength(101)
    expect(recorded.allowedNodeEnvironmentFlags).toHaveLength(268)
    expect(new Set(recorded.allowedNodeEnvironmentFlags).size).toBe(265)
    expect(recorded.argv0).toBe('node')
    expect(recorded.debugPort).toBe(9229)
    expect(recorded.moduleLoadList.length).toBeGreaterThan(50)
    expect(recorded.moduleLoadList.every((entry) => /^(NativeModule|Internal Binding) /.test(entry))).toBe(true)
    // Neither Electron nor Chrome is a component Node was built with.
    expect(Object.keys(recorded.versions)).not.toContain('electron')
    expect(Object.keys(recorded.versions)).not.toContain('chrome')
  })

  it('describes nothing of the machine it was recorded on', () => {
    const text = readFileSync(GENERATED, 'utf8')
    expect(text).not.toMatch(/\/home\/|\/Users\/|C:\\\\/)
  })

  it('names the Node release CI\'s guards and unit tests run on', () => {
    const ci = readFileSync(fileURLToPath(new URL('../../../.github/workflows/ci.yml', import.meta.url)), 'utf8')
    const check = ci.slice(ci.indexOf('\n  check:'), ci.indexOf('\n  pack-smoke:'))
    expect([...new Set(Array.from(check.matchAll(/node-version: '([^']+)'/g), match => match[1]))]).toEqual([recorded.nodeVersion])
  })

  // A distribution's own Node may link shared libraries and so differ in `config` and `versions`: the answers are
  // compared only with the build the official releases are.
  const official = process.versions.node === recorded.nodeVersion && process.platform === 'linux' && process.arch === 'x64' &&
    (process.config.variables as Record<string, unknown>)['node_shared'] === false
  it.skipIf(!official)('agrees with a fresh Node of the same release', () => {
    const fresh = freshNode()
    expect({ ...fresh, moduleLoadList: undefined }).toEqual({ ...recorded, moduleLoadList: undefined })
    expect(fresh.moduleLoadList).toEqual(recorded.moduleLoadList)
  }, 30_000)
})

describe('NODE_IDENTITY', () => {
  it('carries the recorded data, with no inspector: the shim has none', () => {
    expect(NODE_IDENTITY.node).toBe(recorded.nodeVersion)
    expect(NODE_IDENTITY.release).toEqual(recorded.release)
    expect(NODE_IDENTITY.versions).toEqual(recorded.versions)
    expect(NODE_IDENTITY.config).toEqual(recorded.config)
    expect(NODE_IDENTITY.moduleLoadList).toEqual(recorded.moduleLoadList)
    expect(NODE_IDENTITY.allowedNodeEnvironmentFlags).toEqual(recorded.allowedNodeEnvironmentFlags)
    expect(NODE_IDENTITY.argv0).toBe('node')
    expect(NODE_IDENTITY.debugPort).toBe(9229)
    expect(NODE_IDENTITY.features).toEqual({ ...recorded.features, inspector: false })
  })
})

describe('the ids the user and group functions answer', () => {
  it('are the ones os.userInfo() gives', () => {
    const target: GlobalsTarget = {}
    installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
    const { process: page } = target
    const { uid, gid } = userInfo()
    expect([page?.getuid(), page?.geteuid()]).toEqual([uid, uid])
    expect([page?.getgid(), page?.getegid()]).toEqual([gid, gid])
    expect(page?.getgroups()).toEqual([gid])
    // The own id and the own name are accepted; any other id is refused as a user who is not root is refused.
    expect(page?.setuid(uid)).toBeUndefined()
    expect(page?.setuid(userInfo().username)).toBeUndefined()
    expect(() => page?.setuid(uid + 1)).toThrow(expect.objectContaining({ code: 'EPERM' }))
  })
})
