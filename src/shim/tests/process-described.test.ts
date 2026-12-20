// The members of `process` that describe the program and its user rather than do anything: the build Node reports (release,
// versions, config, features, moduleLoadList, argv0, domain, _preload_modules), the flags NODE_OPTIONS may hold, debugPort,
// the source-map flag, `finalization`, `report`, and the eleven functions about users and groups. Each answer is held to what
// Node 24.11.1 answers (a table measured there; the argument errors and the flag set also against the Node running these
// tests, where it is the release and the build recorded), and to the one difference the support table names.

import { isMainThread } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type ShimProcess } from '../globals.js'

type Loose = Record<string, (...args: unknown[]) => unknown>

function install (): ShimProcess {
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  if (target.process === undefined) throw new Error('setup failed')
  return target.process
}

/** What a call did, in the terms the answers differ by: what was thrown, with its code, text and enumerable keys. */
function outcome (fn: () => unknown): unknown {
  try {
    const value = fn()
    return { returned: value === undefined ? 'undefined' : value }
  } catch (error) {
    const thrown = error as Error & { code?: string }
    return { name: thrown.constructor.name, code: thrown.code, message: thrown.message, text: String(thrown), keys: Object.keys(thrown) }
  }
}

const nodeProcess = globalThis.process as unknown as Loose & { allowedNodeEnvironmentFlags: Set<string> }
/** The Node running these tests is the release recorded, as the official Linux x64 build, and the main thread (a thread refuses the setters). */
const official = isMainThread && process.versions.node === NODE_IDENTITY.node && process.platform === 'linux' && process.arch === 'x64' &&
  (process.config.variables as Record<string, unknown>)['node_shared'] === false

afterEach(() => {
  Reflect.deleteProperty(globalThis, Symbol.for('orivon.process.sourceMaps'))
  Reflect.deleteProperty(globalThis, Symbol.for('orivon.process.fs'))
})

describe('release, versions, config, features and the rest of the build', () => {
  it('are Node\'s own: 27 versions in its order, a four-key release, no Electron and no Chrome', () => {
    const page = install()
    expect(Object.keys(page.versions)).toEqual(Object.keys(NODE_IDENTITY.versions))
    expect(Object.keys(page.versions)).toHaveLength(27)
    expect(page.versions['node']).toBe(page.version.slice(1))
    expect(Object.keys(page.versions)).not.toContain('electron')
    expect(Object.keys(page.versions)).not.toContain('chrome')
    expect(page.release['lts']).toBe('Krypton')
    expect(page.release['sourceUrl']).toBe(`https://nodejs.org/download/release/${page.version}/node-${page.version}.tar.gz`)
  })

  it('hold a copy per page, so one page changing its `versions` or its list of modules changes no other', () => {
    const first = install()
    const second = install()
    ;(first.versions as Record<string, string>)['node'] = '0.0.1'
    first.moduleLoadList.push('NativeModule x')
    expect(second.versions['node']).toBe(NODE_IDENTITY.node)
    expect(second.moduleLoadList).toEqual(NODE_IDENTITY.moduleLoadList)
    expect(NODE_IDENTITY.versions['node']).toBe(NODE_IDENTITY.node)
  })

  it('freeze `config` at every depth, as Node does, with its 101 variables', () => {
    const { config } = install()
    expect(Object.keys(config)).toEqual(['target_defaults', 'variables'])
    expect(Object.keys(config.variables as object)).toHaveLength(101)
    const frozen: string[] = []
    const walk = (value: unknown, path: string): void => {
      if (typeof value !== 'object' || value === null) return
      if (!Object.isFrozen(value)) frozen.push(path)
      for (const [key, entry] of Object.entries(value)) walk(entry, `${path}.${key}`)
    }
    walk(config, 'config')
    expect(frozen).toEqual([])
    expect(() => { (config as { variables: { asan: number } }).variables.asan = 1 }).toThrow(TypeError)
    expect(NODE_IDENTITY.config).not.toBe(config)
  })

  it('say the shim has no inspector, and keep Node\'s other features', () => {
    const { features } = install()
    expect(features['inspector']).toBe(false)
    expect(features).toEqual({ ...NODE_IDENTITY.features })
    expect(features['typescript']).toBe('strip')
    expect(features['tls']).toBe(true)
  })

  it('answer argv0, domain and _preload_modules as a program that was just started by `node` does', () => {
    const page = install()
    expect(page.argv0).toBe('node')
    expect(page.domain).toBeNull()
    expect(page._preload_modules).toEqual([])
    expect(page.moduleLoadList.length).toBeGreaterThan(50)
  })
})

describe('allowedNodeEnvironmentFlags', () => {
  // Measured in Node 24.11.1: a flag with or without its dashes, `_` for `-`, and `=value` dropped; nothing that is not a
  // string, nothing that is not a flag Node allows in NODE_OPTIONS.
  const HAS: Array<[unknown, boolean]> = [
    ['--max-old-space-size', true], ['--max_old_space_size', true], ['--max-old-space-size=1', true], ['--max_old_space_size=1', true],
    ['--max-old-space-size=', true], ['--max-old-space-size=1=2', true], ['-r', true], ['--require', true], ['-r=x', true],
    ['x', false], ['', false], ['--', false], ['-', false], ['--MAX-OLD-SPACE-SIZE', false], ['--no-warnings', true], ['--warnings', true],
    ['--no-max-old-space-size', false], ['-p', false], ['--print', false], ['-e', false], ['--eval', false], ['--inspect', true],
    ['--inspect=1', true], ['--expose_gc', true], ['--no_trace_warnings', true], ['--no_trace-warnings', true], ['--import', true],
    ['--test', false], ['--watch', true], ['--env-file', false], ['_', false], ['--help', false], ['-v', false],
    [1, false], [undefined, false], [null, false], [{}, false], [Symbol('a'), false]
  ]

  it.each(HAS)('has(%s) is %s', (key, answer) => {
    expect(install().allowedNodeEnvironmentFlags.has(key as string)).toBe(answer)
  })

  it('is a NodeEnvironmentFlagsSet of 268 flags, and does nothing when it is added to, deleted from or cleared', () => {
    const flags = install().allowedNodeEnvironmentFlags as Set<string>
    expect(flags.constructor.name).toBe('NodeEnvironmentFlagsSet')
    expect(flags).toBeInstanceOf(Set)
    expect(Object.prototype.toString.call(flags)).toBe('[object Set]')
    expect(flags.size).toBe(268)
    expect(flags.add('--zzz')).toBe(flags)
    expect(flags.delete('--inspect')).toBe(false)
    expect(flags.clear()).toBeUndefined()
    expect(flags.size).toBe(268)
    expect(flags.has('--zzz')).toBe(false)
    expect(flags.has('--inspect')).toBe(true)
    expect(Object.isFrozen(flags)).toBe(true)
    expect(Object.isFrozen(Object.getPrototypeOf(flags))).toBe(true)
  })

  it('iterates the flags once each in Node\'s order and calls `forEach` once per entry of its array, as Node does', () => {
    const flags = install().allowedNodeEnvironmentFlags as Set<string>
    const once = [...new Set(NODE_IDENTITY.allowedNodeEnvironmentFlags)]
    expect(once).toHaveLength(265)
    expect([...flags]).toEqual(once)
    expect([...flags.values()]).toEqual(once)
    expect([...flags.keys()]).toEqual(once)
    expect([...flags.entries()]).toEqual(once.map((flag) => [flag, flag]))
    expect(flags[Symbol.iterator]).toBe(flags.values)
    expect(flags.keys).toBe(flags.values)
    const seen: string[] = []
    const calls: Array<[unknown, unknown]> = []
    flags.forEach(function (this: unknown, value, key, set) { seen.push(value); calls.push([key === value, set === flags]); expect(this).toBe('this') }, 'this')
    expect(seen).toEqual(NODE_IDENTITY.allowedNodeEnvironmentFlags)
    expect(seen).toHaveLength(268)
    expect(calls.every(([same, itself]) => same === true && itself === true)).toBe(true)
  })

  it.skipIf(!official)('answers `has` as the Node running the tests does', () => {
    const flags = install().allowedNodeEnvironmentFlags
    for (const [key] of HAS) expect(flags.has(key as string), String(key)).toBe(nodeProcess.allowedNodeEnvironmentFlags.has(key as string))
    expect(flags.size).toBe(nodeProcess.allowedNodeEnvironmentFlags.size)
    expect([...flags]).toEqual([...nodeProcess.allowedNodeEnvironmentFlags])
  })
})

describe('debugPort', () => {
  it('starts at 9229 and takes 0 or a port from 1024 to 65535, as Node does, converting what it is given to an int32', () => {
    const page = install()
    expect(page.debugPort).toBe(9229)
    const set = (value: unknown): unknown => outcome(() => { page.debugPort = value as number; return page.debugPort })
    expect(set(9230)).toEqual({ returned: 9230 })
    expect(set(0)).toEqual({ returned: 0 })
    expect(set(65535)).toEqual({ returned: 65535 })
    expect(set('9231')).toEqual({ returned: 9231 })
    expect(set(1024)).toEqual({ returned: 1024 })
    expect(set(2 ** 32 + 9230)).toEqual({ returned: 9230 })
    for (const value of ['abc', null, undefined, NaN, {}]) expect(set(value)).toEqual({ returned: 0 })
    for (const value of [65536, -1, 1.5, true, 1023, ' 5', '5 ']) {
      expect(set(value)).toEqual({
        name: 'RangeError',
        code: 'ERR_OUT_OF_RANGE',
        message: 'process.debugPort must be 0 or in range 1024 to 65535',
        text: 'RangeError: process.debugPort must be 0 or in range 1024 to 65535',
        keys: ['code']
      })
    }
    expect(set(1n)).toMatchObject({ name: 'TypeError', message: 'Cannot convert a BigInt value to a number' })
    expect(set(Symbol('p'))).toMatchObject({ name: 'TypeError', message: 'Cannot convert a Symbol value to a number' })
    // A refused port leaves the one before it.
    expect(page.debugPort).toBe(0)
  })
})

describe('sourceMapsEnabled and setSourceMapsEnabled', () => {
  it('keep a validated flag in the registered slot, as the object Node\'s getSourceMapsSupport answers, and map nothing', () => {
    const page = install()
    expect(page.sourceMapsEnabled).toBe(false)
    expect(page.setSourceMapsEnabled(true)).toBeUndefined()
    expect(page.sourceMapsEnabled).toBe(true)
    expect((globalThis as unknown as Record<symbol, unknown>)[Symbol.for('orivon.process.sourceMaps')]).toEqual({ enabled: true, nodeModules: true, generatedCode: true })
    expect(install().sourceMapsEnabled).toBe(true)
    page.setSourceMapsEnabled(false)
    expect(page.sourceMapsEnabled).toBe(false)
    expect(Object.getOwnPropertyDescriptor(page, 'sourceMapsEnabled')).toMatchObject({ set: undefined, enumerable: true, configurable: true })
  })

  it.each([[1, 'type number (1)'], [undefined, 'undefined'], ['x', "type string ('x')"], [null, 'null']])('refuses %s as Node does', (value, received) => {
    const page = install()
    const expected = { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: `The "enabled" argument must be of type boolean. Received ${received}`, keys: ['code'] }
    expect(outcome(() => page.setSourceMapsEnabled(value as unknown as boolean))).toMatchObject(expected)
    if (official && value !== null) expect(outcome(() => nodeProcess['setSourceMapsEnabled']?.(value))).toMatchObject(expected)
  })
})

describe('the user and group functions', () => {
  const SETTERS = ['setuid', 'seteuid', 'setgid', 'setegid'] as const

  it('answer the user os.userInfo() describes: a user who is not root, with one group', () => {
    const page = install()
    expect([page.getuid(), page.geteuid(), page.getgid(), page.getegid()]).toEqual([1000, 1000, 1000, 1000])
    expect(page.getgroups()).toEqual([1000])
    expect(page.getgroups()).not.toBe(page.getgroups())
  })

  it.each(SETTERS)('%s does nothing for the own id and the own name, refuses any other id as a user who is not root is refused, and knows only two names', (name) => {
    const page = install() as unknown as Loose
    const group = name.endsWith('gid')
    expect(page[name]?.(1000)).toBeUndefined()
    expect(page[name]?.('user')).toBeUndefined()
    for (const id of [0, 1, 1001, 65534, 'root']) {
      expect(outcome(() => page[name]?.(id))).toEqual({
        name: 'Error', code: 'EPERM', message: 'EPERM, Operation not permitted', text: 'Error: EPERM, Operation not permitted', keys: ['errno', 'code', 'syscall']
      })
    }
    const thrown = (() => { try { page[name]?.(0) } catch (error) { return error as { errno: number, syscall: string } } })()
    expect(thrown).toMatchObject({ errno: 1, syscall: name })
    for (const id of ['nobody1x', '', '1000', '0', 4294967295]) {
      expect(outcome(() => page[name]?.(id))).toEqual({
        name: 'Error',
        code: 'ERR_UNKNOWN_CREDENTIAL',
        message: `${group ? 'Group' : 'User'} identifier does not exist: ${String(id)}`,
        text: `Error [ERR_UNKNOWN_CREDENTIAL]: ${group ? 'Group' : 'User'} identifier does not exist: ${String(id)}`,
        keys: ['code']
      })
    }
  })

  // Every case that throws before the system is asked, which the Node running these tests answers the same whoever runs it.
  const ONE_ARGUMENT: unknown[] = [1.5, -1, 4294967296, 2 ** 40, {}, undefined, null, true, NaN, Infinity, () => {}, Symbol('s'), 1n, 'nobody1x', '', new Number(1), ['x']]

  it.each(SETTERS)('%s refuses what is not an id as Node does', (name) => {
    const page = install() as unknown as Loose
    for (const value of ONE_ARGUMENT) {
      const answer = outcome(() => page[name]?.(value))
      expect(answer, String(value)).toMatchObject({ code: expect.stringMatching(/^ERR_/) })
      if (official) expect(answer, `${String(value)} against Node`).toEqual(outcome(() => nodeProcess[name]?.(value)))
    }
    expect(outcome(() => page[name]?.(-1))).toMatchObject({
      name: 'RangeError', message: 'The value of "id" is out of range. It must be >= 0 && <= 4294967295. Received -1'
    })
    expect(outcome(() => page[name]?.(2 ** 40))).toMatchObject({ message: 'The value of "id" is out of range. It must be >= 0 && <= 4294967295. Received 1_099_511_627_776' })
    expect(outcome(() => page[name]?.(1.5))).toMatchObject({ message: 'The value of "id" is out of range. It must be an integer. Received 1.5' })
    expect(outcome(() => page[name]?.({}))).toMatchObject({
      name: 'TypeError', message: 'The "id" argument must be one of type number or string. Received an instance of Object'
    })
  })

  const GROUP_LISTS: unknown[] = [
    undefined, 1, {}, 'a', new Set([1]), new Uint32Array([1]), [{}], [null], [,], [1.5], [-1], [4294967296], ['xxx'], [4294967295],
    [1000, 'xxx'], [1.5, 'xxx'], ['xxx', 1.5], ['root', 'xxx']
  ]

  it('setgroups refuses what Node refuses before it asks the system, and is refused after, as for a user who is not root', () => {
    const page = install()
    for (const groups of GROUP_LISTS) {
      const answer = outcome(() => page.setgroups(groups as number[]))
      expect(answer, String(groups)).toMatchObject({ code: expect.stringMatching(/^ERR_/) })
      if (official) expect(answer, `${String(groups)} against Node`).toEqual(outcome(() => nodeProcess['setgroups']?.(groups)))
    }
    expect(outcome(() => page.setgroups([1.5, 'xxx']))).toMatchObject({ message: 'The value of "groups[0]" is out of range. It must be an integer. Received 1.5' })
    expect(outcome(() => page.setgroups(['xxx', 1.5]))).toMatchObject({ message: 'The value of "groups[1]" is out of range. It must be an integer. Received 1.5' })
    expect(outcome(() => page.setgroups([{}] as never))).toMatchObject({ message: 'The "groups[0]" argument must be one of type number or string. Received an instance of Object' })
    expect(outcome(() => page.setgroups(1 as never))).toMatchObject({ message: 'The "groups" argument must be an instance of Array. Received type number (1)' })
    expect(outcome(() => page.setgroups(['xxx']))).toMatchObject({ message: 'Group identifier does not exist: xxx' })
    for (const groups of [[], [1000], [0], ['root'], ['user'], [1000, 0]]) {
      expect(outcome(() => page.setgroups(groups))).toMatchObject({ code: 'EPERM', message: 'EPERM, Operation not permitted', keys: ['errno', 'code', 'syscall'] })
    }
  })

  const INIT_ARGUMENTS: unknown[][] = [
    [], ['root'], [{}, 0], [1.5, {}], ['root', 1.5], ['root', -1], ['root', {}], [true, 0], [NaN, 0], [-1, 0], ['root', 4294967296],
    ['root', 'nobody1x'], ['root', ''], ['root', 4294967295], [4294967295, 0]
  ]

  it('initgroups checks the user first, then the group, and is refused after, as for a user who is not root', () => {
    const page = install()
    for (const args of INIT_ARGUMENTS) {
      const answer = outcome(() => page.initgroups(...(args as [number, number])))
      expect(answer, JSON.stringify(args)).toMatchObject({ code: expect.stringMatching(/^ERR_/) })
      if (official) expect(answer, `${JSON.stringify(args)} against Node`).toEqual(outcome(() => nodeProcess['initgroups']?.(...args)))
    }
    expect(outcome(() => page.initgroups({} as never, 1.5))).toMatchObject({ name: 'TypeError', message: 'The "user" argument must be one of type number or string. Received an instance of Object' })
    expect(outcome(() => page.initgroups('root', undefined as never))).toMatchObject({ message: 'The "extraGroup" argument must be one of type number or string. Received undefined' })
    for (const args of [['root', 0], ['user', 1000], [1000, 'root'], [0, 0], ['nobody1x', 0], ['', 0]] as Array<[number | string, number | string]>) {
      expect(outcome(() => page.initgroups(...args))).toMatchObject({ code: 'EPERM', keys: ['errno', 'code', 'syscall'] })
    }
    expect(outcome(() => page.initgroups(99999, 0))).toMatchObject({ code: 'ERR_UNKNOWN_CREDENTIAL', message: 'User identifier does not exist: 99999' })
  })

  it('have Node\'s lengths', () => {
    const page = install() as unknown as Record<string, { length: number }>
    const lengths = Object.fromEntries(['getuid', 'geteuid', 'getgid', 'getegid', 'getgroups', 'setuid', 'seteuid', 'setgid', 'setegid', 'setgroups', 'initgroups'].map((name) => [name, page[name]?.length]))
    expect(lengths).toEqual({ getuid: 0, geteuid: 0, getgid: 0, getegid: 0, getgroups: 0, setuid: 1, seteuid: 1, setgid: 1, setegid: 1, setgroups: 1, initgroups: 2 })
  })
})

describe('finalization', () => {
  it('has Node\'s three calls', () => {
    const { finalization } = install()
    expect(Object.keys(finalization)).toEqual(['register', 'registerBeforeExit', 'unregister'])
    expect([finalization.register.length, finalization.registerBeforeExit.length, finalization.unregister.length]).toEqual([2, 2, 1])
  })

  it.each([[undefined, 'undefined'], [1, 'type number (1)'], [null, 'null'], ['s', "type string ('s')"], [[], 'an instance of Array']])('refuses %s as the object, as Node does', (value, received) => {
    const { finalization } = install()
    for (const call of [finalization.register, finalization.registerBeforeExit]) {
      expect(outcome(() => { call(value as object, () => {}) })).toEqual({
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
        message: `The "obj" argument must be of type object. Received ${received}`,
        text: `TypeError [ERR_INVALID_ARG_TYPE]: The "obj" argument must be of type object. Received ${received}`,
        keys: ['code']
      })
    }
  })

  it('runs a callback with its object on the process\'s \'exit\' and another on \'beforeExit\', each once, and an object that is a function is accepted', () => {
    const page = install()
    const events: Array<[string, boolean, string]> = []
    const exiting = {}
    const alsoExiting = (): void => {}
    const before = {}
    page.finalization.register(exiting, (object, event) => events.push(['exit', object === exiting, event]))
    page.finalization.register(alsoExiting, (object, event) => events.push(['exit', object === alsoExiting, event]))
    page.finalization.registerBeforeExit(before, (object, event) => events.push(['before', object === before, event]))
    expect([page.listenerCount('exit'), page.listenerCount('beforeExit')]).toEqual([1, 1])
    page.emit('beforeExit', 0)
    expect(events).toEqual([['before', true, 'beforeExit']])
    page.emit('exit', 0)
    expect(events).toEqual([['before', true, 'beforeExit'], ['exit', true, 'exit'], ['exit', true, 'exit']])
    page.emit('exit', 0)
    page.emit('beforeExit', 0)
    expect(events).toHaveLength(3)
  })

  it('takes an object off with unregister, and takes its listener off with the last object', () => {
    const page = install()
    const run = vi.fn()
    const kept = {}
    const gone = {}
    page.finalization.register(gone, run)
    page.finalization.register(kept, run)
    page.finalization.unregister(gone)
    expect(page.listenerCount('exit')).toBe(1)
    page.finalization.unregister(kept)
    expect(page.listenerCount('exit')).toBe(0)
    page.emit('exit', 0)
    expect(run).not.toHaveBeenCalled()
    expect(outcome(() => { page.finalization.unregister(1 as unknown as object) })).toEqual({ returned: 'undefined' })
  })

  it('refuses a token that is not an object once something is registered, with the engine\'s own error', () => {
    const page = install()
    page.finalization.register({}, () => {})
    expect(outcome(() => { page.finalization.unregister(1 as unknown as object) })).toMatchObject({ name: 'TypeError', message: "Invalid unregisterToken ('1')" })
  })

  it('warns once per call, as Node\'s experimental features do', async () => {
    const page = install()
    const warnings: Array<{ name: string, message: string }> = []
    page.on('warning', (warning: { name: string, message: string }) => warnings.push({ name: warning.name, message: warning.message }))
    const thing = {}
    page.finalization.register(thing, () => {})
    page.finalization.register({}, () => {})
    page.finalization.registerBeforeExit({}, () => {})
    page.finalization.unregister(thing)
    page.finalization.unregister(thing)
    // A warning is emitted on a later tick, as Node's is.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(warnings.map((warning) => warning.message)).toEqual([
      'process.finalization.register is an experimental feature and might change at any time',
      'process.finalization.registerBeforeExit is an experimental feature and might change at any time',
      'process.finalization.unregister is an experimental feature and might change at any time'
    ])
    expect(new Set(warnings.map((warning) => warning.name))).toEqual(new Set(['ExperimentalWarning']))
  })
})
