// process.getBuiltinModule, binding, loadEnvFile and the internals that only report or do nothing (_linkedBinding,
// _debugProcess, _debugEnd, the profiler notifiers, _tickCallback). Each is compared with the Node running this test where
// Node answers the same way; what a bundle without the module registry cannot answer is checked as the row notes say.

import assert from 'node:assert/strict'
import nodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../globals.js'
import type { ShimProcess } from '../globals-types.js'
import { registerBuiltin } from '../polyfills/cjs-builtins.js'
import { FS_CONSTANTS } from '../fs/constants.js'
import { constants as shimOsConstants } from '../polyfills/os-constants.js'
import { HOST_IS_LINUX } from './support/linux-errno.js'

// Node's fs constants are the oracle on Linux x86-64 only: Linux on arm64 numbers O_DIRECTORY and O_NOFOLLOW differently.
const HOST_IS_LINUX_X64 = HOST_IS_LINUX && globalThis.process.arch === 'x64'

function install (): ShimProcess {
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  return target.process as ShimProcess
}

interface Failure { threw: true, name: string, code: unknown, text: string, keys: string[] }
function outcome (call: () => unknown): { threw: false, value: unknown } | Failure {
  try {
    return { threw: false, value: call() }
  } catch (error) {
    const failure = error as Error & { code?: unknown }
    return { threw: true, name: failure.name, code: failure.code, text: String(failure), keys: Object.keys(failure) }
  }
}

const nodeProcess = globalThis.process as unknown as {
  binding: (name: unknown) => Record<string, Record<string, unknown>>
  getBuiltinModule: (id: unknown) => unknown
  loadEnvFile: (path?: unknown) => void
  _linkedBinding: (name: unknown) => unknown
  _debugProcess: (...args: unknown[]) => unknown
  version: string
}
const slots = globalThis as unknown as Record<symbol, unknown>
const FS_SLOT = Symbol.for('orivon.process.fs')

describe('process.getBuiltinModule', () => {
  it('answers a module the registry holds, with or without the node: prefix, and the same object each time', () => {
    const process = install()
    expect(process.getBuiltinModule('path')).toBe(process.getBuiltinModule('node:path'))
    expect(process.getBuiltinModule('path')).toBeDefined()
    expect(typeof (process.getBuiltinModule('fs') as { readFileSync: unknown }).readFileSync).toBe('function')
    expect(process.getBuiltinModule('process')).toBeDefined()
    expect(process.getBuiltinModule('fs/promises')).toBeDefined()
  })

  it('answers undefined for an id that is not a Node built-in, including one the registry holds', () => {
    const process = install()
    registerBuiltin('electron', { notNode: true })
    for (const id of ['nope', 'electron', 'node:electron', 'internal/util', 'node:internal/util', '', 'node:', 'FS', 'node:node:fs', 'fs ', 'ws']) {
      expect(process.getBuiltinModule(id), id).toBeUndefined()
      expect(outcome(() => nodeProcess.getBuiltinModule(id)), id).toEqual({ threw: false, value: undefined })
    }
  })

  it('answers the built-ins Node has only under the node: prefix by that prefix alone', () => {
    const process = install()
    const modules = { sqlite: { sqlite: true }, test: { test: true }, sea: { sea: true }, 'test/reporters': { reporters: true } }
    for (const [id, exports] of Object.entries(modules)) registerBuiltin(id, exports)
    for (const [id, exports] of Object.entries(modules)) {
      expect(process.getBuiltinModule(id), id).toBeUndefined()
      expect(process.getBuiltinModule(`node:${id}`), id).toBe(exports)
      // Node answers the same way: bare, nothing; prefixed, the module.
      expect(nodeProcess.getBuiltinModule(id), id).toBeUndefined()
      expect(nodeProcess.getBuiltinModule(`node:${id}`), id).toBeDefined()
    }
  })

  it('refuses an id that is not a string with Node\'s error', () => {
    const process = install()
    for (const id of [1, undefined, null, {}, [], true, Symbol('x'), 1n, () => {}]) {
      const shim = outcome(() => process.getBuiltinModule(id as never))
      expect(shim, String(typeof id)).toEqual(outcome(() => nodeProcess.getBuiltinModule(id)))
      expect(shim).toMatchObject({ threw: true, code: 'ERR_INVALID_ARG_TYPE' })
    }
    expect(outcome(() => process.getBuiltinModule(...([] as unknown as [string])))).toEqual(outcome(() => nodeProcess.getBuiltinModule(undefined)))
  })

  it('has one parameter', () => {
    expect(install().getBuiltinModule.length).toBe(1)
  })
})

describe('process.binding', () => {
  it('refuses a name it cannot answer with Node\'s Error, which has no code', () => {
    const process = install()
    for (const name of ['v8', 'crypto', 'natives', 'nope', '', 'constants ', 1, undefined, null, {}]) {
      const shim = outcome(() => process.binding(name as never))
      expect(shim, String(name)).toMatchObject({ threw: true, name: 'Error', keys: [] })
      expect((shim as Failure).text, String(name)).toBe(`Error: No such module: ${name as string}`)
    }
    // Node answers `natives`, `fs` and the others with its own C++ objects: the names left out are the shim's limit.
    expect(outcome(() => nodeProcess.binding('v8'))).toMatchObject({ threw: true, text: 'Error: No such module: v8' })
    expect(outcome(() => nodeProcess.binding(undefined))).toMatchObject({ threw: true, text: 'Error: No such module: undefined' })
  })

  it('answers `config` with Node\'s keys, and the same object each time', () => {
    const process = install()
    const config = process.binding('config') as Record<string, unknown>
    expect(Object.keys(config)).toEqual(Object.keys(nodeProcess.binding('config')))
    expect(config['bits']).toBe(64)
    expect(config['hasInspector']).toBe(false)
    expect(typeof (config['getDefaultLocale'] as () => unknown)()).toBe('string')
    expect(process.binding('config')).toBe(config)
  })

  it('answers `constants` with Node\'s six groups, os, fs, trace and internal equal to Node\'s', () => {
    const process = install()
    const constants = process.binding('constants') as Record<string, Record<string, unknown>>
    const node = nodeProcess.binding('constants')
    expect(Object.keys(constants)).toEqual(Object.keys(node))
    // Node reads the system's os and fs constants once at start (macOS numbers O_CREAT 512 and has no O_DIRECT; Windows has
    // neither the dlopen flags nor most signals), so the running Node is the oracle only where it is Node on Linux; on any
    // other host the tables are the shim's own, which os.test.ts and fs/tests/constants.test.ts hold to Node there. The
    // trace and internal groups are Node's own on every host.
    const linux = { os: HOST_IS_LINUX ? node['os'] : shimOsConstants, fs: HOST_IS_LINUX_X64 ? node['fs'] : FS_CONSTANTS }
    for (const [group, expected] of [['os', linux.os], ['fs', linux.fs], ['trace', node['trace']], ['internal', node['internal']]] as const) {
      assert.deepStrictEqual(constants[group], expected, group)
    }
    expect(constants['os']).toBe((process.getBuiltinModule('os') as { constants: unknown }).constants)
    expect(process.binding('constants')).toBe(constants)
  })

  it('answers `constants.crypto` and `constants.zlib` with the tables of those modules, which hold what the shim implements', () => {
    const process = install()
    const constants = process.binding('constants') as Record<string, Record<string, unknown>>
    expect(constants['crypto']).toBe((process.getBuiltinModule('crypto') as { constants: unknown }).constants)
    expect(constants['zlib']).toBe((process.getBuiltinModule('zlib') as { constants: unknown }).constants)
    // Every value both tables have in common is Node's.
    const node = nodeProcess.binding('constants')
    // zlib's group is Node's whole table, a plain object, not a member that refuses when called.
    expect(typeof constants['zlib']).toBe('object')
    assert.deepStrictEqual({ ...constants['zlib'] }, { ...node['zlib'] })
    for (const group of ['crypto', 'zlib'] as const) {
      for (const [key, value] of Object.entries(constants[group]!)) {
        if (key in node[group]!) expect(value, `${group}.${key}`).toBe(node[group]![key])
      }
    }
  })

  it('answers `util` with the sixteen predicates of Node\'s util binding', () => {
    const util = install().binding('util') as Record<string, (value: unknown) => boolean>
    expect(Object.keys(util)).toEqual(Object.keys(nodeProcess.binding('util')))
    expect(util['isArrayBuffer']?.(new ArrayBuffer(1))).toBe(true)
    expect(util['isArrayBuffer']?.({})).toBe(false)
    expect(util['isMap']?.(new Map())).toBe(true)
    expect(util['isRegExp']?.(/x/)).toBe(true)
    expect(util['isUint8Array']?.(new Uint8Array(1))).toBe(true)
    expect(util['isExternal']?.({})).toBe(false)
  })

  it('answers `os` with the functions of Node\'s os binding that a page can answer', () => {
    const os = install().binding('os') as Record<string, (...args: unknown[]) => unknown>
    expect(Object.keys(os).every((key) => key in nodeProcess.binding('os'))).toBe(true)
    expect(typeof os['getHostname']?.()).toBe('string')
    const information = os['getOSInformation']?.() as string[]
    expect(information).toHaveLength(4)
    expect([information[0], information[3]]).toEqual(['Linux', 'x86_64'])
    expect(os['getHomeDirectory']?.()).toBe(VIRTUAL_ROOT)
    expect(os['isBigEndian']).toBe(false)
    const load = new Float64Array(3)
    os['getLoadAvg']?.(load)
    expect(Array.from(load)).toHaveLength(3)
    expect(os['getFreeMem']?.()).toBeLessThan(Number.MAX_VALUE)
  })

  it('has one parameter', () => {
    expect(install().binding.length).toBe(1)
  })
})

describe('process.loadEnvFile', () => {
  const directory = nodeFs.mkdtempSync(join(tmpdir(), 'orivon-load-env-'))
  const KEYS = ['ORIVON_TEST_ENV_A', 'ORIVON_TEST_ENV_B', 'ORIVON_TEST_ENV_C', 'ORIVON_TEST_ENV_KEPT', 'ORIVON_TEST_ENV_X']
  const readCalls: unknown[][] = []
  const nodeEnv = globalThis.process.env as Record<string, string | undefined>

  beforeAll(() => {
    nodeFs.writeFileSync(join(directory, 'one.env'), 'ORIVON_TEST_ENV_A=1\nORIVON_TEST_ENV_B=two words\nORIVON_TEST_ENV_KEPT=fromfile\n# comment\nORIVON_TEST_ENV_C="q\\nz"\n')
    nodeFs.writeFileSync(join(directory, 'two.env'), 'ORIVON_TEST_ENV_X=custom')
    slots[FS_SLOT] = { readFileSync: (...args: unknown[]) => { readCalls.push(args); return (nodeFs.readFileSync as (...forwarded: unknown[]) => unknown)(...args) } }
  })
  afterEach(() => {
    for (const key of KEYS) delete nodeEnv[key]
    readCalls.length = 0
  })
  afterAll(() => {
    delete slots[FS_SLOT]
    nodeFs.rmSync(directory, { recursive: true, force: true })
  })

  function keysAfter (load: (process: ShimProcess) => void): Record<string, string | undefined> {
    const process = install()
    for (const key of KEYS) delete process.env[key]
    process.env['ORIVON_TEST_ENV_KEPT'] = 'kept'
    load(process)
    return Object.fromEntries(KEYS.map((key) => [key, process.env[key]]))
  }

  it('sets the keys the file has and process.env lacks, and keeps the ones it has, as Node does', () => {
    const file = join(directory, 'one.env')
    const shim = keysAfter((process) => { expect(process.loadEnvFile(file)).toBeUndefined() })
    nodeEnv['ORIVON_TEST_ENV_KEPT'] = 'kept'
    nodeProcess.loadEnvFile(file)
    const node = Object.fromEntries(KEYS.map((key) => [key, nodeEnv[key]]))
    expect(shim).toEqual(node)
    expect(shim).toMatchObject({ ORIVON_TEST_ENV_A: '1', ORIVON_TEST_ENV_B: 'two words', ORIVON_TEST_ENV_C: 'q\nz', ORIVON_TEST_ENV_KEPT: 'kept' })
  })

  it('reads .env when given no path, undefined or null, through the synchronous fs', () => {
    const process = install()
    for (const path of [undefined, null]) {
      readCalls.length = 0
      expect(() => process.loadEnvFile(path as never)).toThrow(/ENOENT/)
      expect(readCalls).toEqual([['.env', 'utf8']])
    }
    readCalls.length = 0
    expect(() => process.loadEnvFile()).toThrow(/ENOENT/)
    expect(readCalls).toEqual([['.env', 'utf8']])
  })

  it('takes a Buffer or a URL path, as Node does', () => {
    const file = join(directory, 'two.env')
    expect(keysAfter((process) => { process.loadEnvFile(new Uint8Array(Buffer.from(file))) })['ORIVON_TEST_ENV_X']).toBe('custom')
    expect(keysAfter((process) => { process.loadEnvFile(new URL(`file://${file}`)) })['ORIVON_TEST_ENV_X']).toBe('custom')
  })

  it('throws Node\'s ENOENT for a file that is not there, with its four enumerable keys', () => {
    const process = install()
    const missing = join(directory, 'missing.env')
    const shim = outcome(() => process.loadEnvFile(missing))
    expect(shim).toEqual(outcome(() => nodeProcess.loadEnvFile(missing)))
    expect(shim).toMatchObject({ threw: true, code: 'ENOENT', keys: ['errno', 'code', 'syscall', 'path'] })
  })

  it('refuses a path that is not a string, a Buffer or a URL with Node\'s error', () => {
    const process = install()
    for (const path of [1, {}, true, 1n, [], () => {}]) {
      const shim = outcome(() => process.loadEnvFile(path as never))
      expect(shim, String(typeof path)).toEqual(outcome(() => nodeProcess.loadEnvFile(path)))
      expect(shim).toMatchObject({ threw: true, code: 'ERR_INVALID_ARG_TYPE' })
    }
  })

  it('names a directory as Node does: contents that are not a string', () => {
    const process = install()
    const shim = outcome(() => process.loadEnvFile(directory))
    const node = outcome(() => nodeProcess.loadEnvFile(directory))
    // Node on Windows words the error with the namespaced path it opened (`\\?\C:\...`); Node on Linux, where the namespaced path is the path, with the path as given.
    if (globalThis.process.platform === 'win32' && node.threw) node.text = node.text.replace("'\\\\?\\", "'")
    expect(shim).toEqual(node)
    expect(shim).toMatchObject({ threw: true, name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' })
  })

  it('with no synchronous fs in the bundle throws the ENOENT of an unreadable path', () => {
    delete slots[FS_SLOT]
    try {
      const failure = outcome(() => install().loadEnvFile(join(directory, 'one.env')))
      expect(failure).toMatchObject({ threw: true, name: 'Error', code: 'ENOENT', keys: ['errno', 'code', 'syscall', 'path'] })
      expect((failure as Failure).text).toBe(`Error: ENOENT: no such file or directory, open '${join(directory, 'one.env')}'`)
      expect(outcome(() => install().loadEnvFile('.env'))).toMatchObject({ text: "Error: ENOENT: no such file or directory, open '.env'" })
      expect(outcome(() => install().loadEnvFile(1 as never))).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
    } finally {
      slots[FS_SLOT] = { readFileSync: (...args: unknown[]) => (nodeFs.readFileSync as (...forwarded: unknown[]) => unknown)(...args) }
    }
  })

  it('has no required parameter', () => {
    expect(install().loadEnvFile.length).toBe(0)
  })
})

describe('the internals that report or do nothing', () => {
  it('_linkedBinding throws Node\'s plain Error with the code ERR_INVALID_MODULE for every name', () => {
    const process = install()
    for (const name of ['x', undefined, 1, {}, Symbol('s')]) {
      const shim = outcome(() => process._linkedBinding(name as never))
      expect(shim, String(typeof name)).toEqual(outcome(() => nodeProcess._linkedBinding(name)))
      expect(shim).toMatchObject({ threw: true, name: 'Error', code: 'ERR_INVALID_MODULE', keys: ['code'] })
    }
    expect(process._linkedBinding.length).toBe(1)
  })

  it('_debugProcess needs one argument and signals nothing', () => {
    const process = install()
    const none = outcome(() => process._debugProcess(...([] as unknown as [number])))
    expect(none).toEqual(outcome(() => nodeProcess._debugProcess()))
    expect(none).toMatchObject({ threw: true, name: 'TypeError', code: 'ERR_MISSING_ARGS', text: 'TypeError: Invalid number of arguments.' })
    expect(process._debugProcess(123_456_789)).toBeUndefined()
    expect(process._debugProcess.length).toBe(0)
  })

  it('_debugEnd, the profiler idle notifiers and _tickCallback return undefined, as Node\'s do', () => {
    const process = install()
    expect(process._debugEnd()).toBeUndefined()
    expect(process._startProfilerIdleNotifier()).toBeUndefined()
    expect(process._stopProfilerIdleNotifier()).toBeUndefined()
    expect(process._tickCallback()).toBeUndefined()
    for (const member of ['_debugEnd', '_startProfilerIdleNotifier', '_stopProfilerIdleNotifier', '_tickCallback'] as const) {
      expect(process[member].length, member).toBe(0)
    }
  })
})

// Last, because it replaces every module of the registry with a marker.
describe('process.getBuiltinModule against Node\'s own list', () => {
  // Taken from the Node running the test: this fails when a later Node adds a built-in the list lacks.
  it.skipIf(nodeProcess.version !== 'v24.11.1')('knows every id Node 24.11.1 lists in builtinModules, and no other', async () => {
    const process = install()
    const { builtinModules } = await import('node:module')
    const marker = { marker: true }
    const ids = builtinModules.map((id) => id.replace(/^node:/, ''))
    for (const id of ids) registerBuiltin(id, marker)
    for (const id of builtinModules) expect(process.getBuiltinModule(id), id).toBe(marker)
    for (const id of ids.filter((entry) => builtinModules.includes(`node:${entry}`))) expect(process.getBuiltinModule(id), id).toBeUndefined()
  })
})
