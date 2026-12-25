// The `os` module target: os-browserify's answers, with platform, type and arch
// agreeing with `process` and the directories moved to the virtual root every
// other Node-shaped path agrees on.

import { describe, expect, it, vi } from 'vitest'
import nodeOs from 'node:os'
import os, { constants, cpus, devNull, homedir, tmpdir } from '../os.js'
import { NODE_IDENTITY } from '../../node-identity.js'
import { VIRTUAL_ROOT, VIRTUAL_TMPDIR } from '../../virtual-root.js'

describe('os', () => {
  it('homedir() and tmpdir() name the virtual root and its tmp folder', () => {
    expect(homedir()).toBe(VIRTUAL_ROOT)
    expect(tmpdir()).toBe(VIRTUAL_TMPDIR)
    expect(os.homedir()).toBe(VIRTUAL_ROOT)
  })

  // `os.cpus().length` sizes worker pools; os-browserify's empty array
  // makes that zero.
  it('cpus() has one entry per logical core the browser reports', () => {
    expect(cpus().length).toBe(Math.max(1, globalThis.navigator?.hardwareConcurrency ?? 1))
    expect(os.availableParallelism()).toBe(cpus().length)
  })

  it('keeps os-browserify\'s own answers for the rest', () => {
    expect(os.EOL).toBe('\n')
    expect(os.endianness()).toBe('LE')
  })

  // d-0594: Node-shaped by default. os and process answer alike, so a library comparing the two sees one machine.
  it('platform(), type() and arch() are the ones process reports', () => {
    expect(os.platform()).toBe(NODE_IDENTITY.platform)
    expect(os.platform()).toBe('linux')
    expect(os.type()).toBe('Linux')
    expect(os.arch()).toBe(NODE_IDENTITY.arch)
    expect(os.arch()).toBe('x64')
  })

  it('has every name Node\'s os has, and a name Node\'s os lacks is undefined, as in Node', () => {
    expect(Object.keys(nodeOs).filter((name) => !(name in os))).toEqual([])
    expect((os as unknown as { notAnOsMember?: unknown }).notAnOsMember).toBeUndefined()
  })
})

describe('os.userInfo', () => {
  const encodings = ['utf8', 'UTF-8', 'ascii', 'latin1', 'binary', 'hex', 'base64', 'base64url', 'ucs2', 'utf16le', 'Hex'] as const

  it('answers the placeholder user: not root, at the virtual root, with the POSIX shell, on a null-prototype object', () => {
    const info = os.userInfo()
    expect(Object.getPrototypeOf(info)).toBeNull()
    expect(Object.keys(info)).toEqual(['uid', 'gid', 'username', 'homedir', 'shell'])
    expect(info).toEqual(expect.objectContaining({ uid: 1000, gid: 1000, username: 'user', homedir: os.homedir(), shell: '/bin/sh' }))
    expect(info.homedir).toBe(VIRTUAL_ROOT)
    expect(Object.getOwnPropertyDescriptor(info, 'uid')).toEqual({ value: 1000, writable: true, enumerable: true, configurable: true })
    expect(os.userInfo()).not.toBe(info)
  })

  it('takes options only from an object, as Node does: any other argument is the default', () => {
    const plain = os.userInfo()
    for (const argument of [undefined, null, 'buffer', 1, true, [], () => 0, {}, { encoding: null }, { encoding: 5 }, { encoding: 'bogus' }, { encoding: 'utf8' }]) {
      expect(os.userInfo(argument as never)).toEqual(plain)
      expect(nodeOs.userInfo(argument as never)).toEqual(expect.objectContaining({ username: nodeOs.userInfo().username }))
    }
  })

  it('returns Buffers for encoding "buffer" in any case, as Node does', () => {
    for (const name of ['buffer', 'BUFFER', 'Buffer']) {
      const info = os.userInfo({ encoding: name })
      const real = nodeOs.userInfo({ encoding: name } as never) as unknown as ReturnType<typeof os.userInfo>
      for (const field of ['username', 'homedir'] as const) {
        expect(info[field]).toBeInstanceOf(Uint8Array)
        expect(Buffer.isBuffer(real[field])).toBe(true)
      }
      expect(Buffer.from(info.username as unknown as Uint8Array).toString()).toBe('user')
      expect(Buffer.from(info.homedir as unknown as Uint8Array).toString()).toBe(VIRTUAL_ROOT)
      expect(Buffer.from(info.shell as unknown as Uint8Array).toString()).toBe('/bin/sh')
      expect(info.uid).toBe(1000)
    }
  })

  it.each(encodings)('encodes the text as Buffer does for the encoding %s, which is how Node encodes it', (encoding) => {
    const info = os.userInfo({ encoding })
    const real = nodeOs.userInfo({ encoding } as never)
    // Node's rule, measured on the host's own user: the bytes of the text, shown in the encoding.
    expect(real.username).toBe(Buffer.from(nodeOs.userInfo().username).toString(encoding as BufferEncoding))
    expect(info.username).toBe(Buffer.from('user').toString(encoding as BufferEncoding))
    expect(info.homedir).toBe(Buffer.from(VIRTUAL_ROOT).toString(encoding as BufferEncoding))
    expect(info.shell).toBe(Buffer.from('/bin/sh').toString(encoding as BufferEncoding))
  })

  it('leaves the text as it is for an encoding it does not know, as Node does', () => {
    expect(os.userInfo({ encoding: 'no-such-encoding' }).username).toBe('user')
    expect(nodeOs.userInfo({ encoding: 'no-such-encoding' } as never).username).toBe(nodeOs.userInfo().username)
  })
})

describe('os.version and os.machine', () => {
  it('answer fixed Linux strings that agree with arch()', () => {
    expect(os.version()).toBe('#1 SMP PREEMPT_DYNAMIC')
    expect(os.version()).toBe(os.version())
    expect(os.machine()).toBe('x86_64')
    expect(os.arch()).toBe('x64')
    expect(typeof os.version()).toBe(typeof nodeOs.version())
    expect(typeof os.machine()).toBe(typeof nodeOs.machine())
  })

  it.runIf(process.platform === 'linux' && process.arch === 'x64')('machine() is the host\'s own on a Linux x64 host', () => {
    expect(os.machine()).toBe(nodeOs.machine())
    expect(os.version().startsWith('#')).toBe(nodeOs.version().startsWith('#'))
  })
})

describe('os.getPriority and os.setPriority', () => {
  type PriorityApi = { setPriority: (pid: number, priority?: number) => void }

  /** What a call throws, as the three things an app reads of the error. */
  function thrown (call: () => unknown): { name: string, code: unknown, message: string } | undefined {
    try { call() } catch (error) {
      const caught = error as Error & { code?: unknown }
      return { name: caught.name, code: caught.code, message: caught.message }
    }
    return undefined
  }

  const badPids: unknown[] = [null, '1', '', 1.5, -0.5, 2 ** 31, -(2 ** 31) - 1, 2 ** 40, NaN, Infinity, -Infinity, {}, [], true, () => 0, Symbol.iterator]
  const badPriorities: unknown[] = [null, '1', 1.5, 20, -21, 2 ** 31, 2 ** 40, NaN, Infinity, {}, true]

  it.each(badPids.map((value) => [typeof value === 'symbol' || typeof value === 'bigint' ? String(value) : JSON.stringify(value) ?? typeof value, value] as const))(
    'getPriority(%s) throws what Node throws before it asks the system', (_label, pid) => {
      const real = thrown(() => nodeOs.getPriority(pid as number))
      expect(real).toBeDefined()
      expect(thrown(() => os.getPriority(pid as number))).toEqual(real)
    })

  it.each(badPids.map((value) => [typeof value === 'symbol' || typeof value === 'bigint' ? String(value) : JSON.stringify(value) ?? typeof value, value] as const))(
    'setPriority(%s, 0) throws what Node throws for a bad pid', (_label, pid) => {
      const real = thrown(() => nodeOs.setPriority(pid as number, 0))
      expect(real).toBeDefined()
      expect(thrown(() => os.setPriority(pid as number, 0))).toEqual(real)
    })

  it.each(badPriorities.map((value) => [JSON.stringify(value) ?? typeof value, value] as const))(
    'setPriority(0, %s) throws what Node throws for a bad priority', (_label, priority) => {
      const real = thrown(() => nodeOs.setPriority(0, priority as number))
      expect(real).toBeDefined()
      expect(thrown(() => os.setPriority(0, priority as number))).toEqual(real)
    })

  it('setPriority() with no arguments, and with the priority alone out of range, throws what Node throws', () => {
    for (const call of [
      (api: PriorityApi) => api.setPriority(undefined as never),
      (api: PriorityApi) => api.setPriority(20),
      (api: PriorityApi) => api.setPriority(-21),
      (api: PriorityApi) => api.setPriority('1' as never),
      (api: PriorityApi) => api.setPriority(-1, 20),
      (api: PriorityApi) => api.setPriority(-1.5, 20)
    ]) {
      const real = thrown(() => call(nodeOs))
      expect(real).toBeDefined()
      expect(thrown(() => call(os))).toEqual(real)
    }
  })

  it('checks the pid before the priority, as Node does', () => {
    expect(thrown(() => os.setPriority(1.5, 99))?.message).toMatch(/"pid"/)
    expect(thrown(() => os.setPriority(1, 99))?.message).toMatch(/"priority"/)
  })

  it('answers the normal priority for any valid pid, and setPriority keeps nothing', () => {
    expect([os.getPriority(), os.getPriority(0), os.getPriority(undefined), os.getPriority(1), os.getPriority(-1), os.getPriority(2 ** 31 - 1)]).toEqual([0, 0, 0, 0, 0, 0])
    // Node would change this test process's own priority for a valid call, so Node's setPriority is not called here.
    expect(os.setPriority(19)).toBeUndefined()
    expect(os.setPriority(0, -20)).toBeUndefined()
    expect(os.setPriority(1, 5)).toBeUndefined()
    expect(os.setPriority(0, undefined)).toBeUndefined()
    expect(os.getPriority(0)).toBe(0)
  })

  it('have Node\'s arity', () => {
    expect([os.getPriority.length, os.setPriority.length, os.userInfo.length, os.version.length, os.machine.length])
      .toEqual([nodeOs.getPriority.length, nodeOs.setPriority.length, nodeOs.userInfo.length, nodeOs.version.length, nodeOs.machine.length])
  })
})

describe('os.constants and os.devNull', () => {
  /** A table's own keys in order, each with the attributes it carries, recursively: everything an app can observe of its shape. */
  function shapeOf (table: object): unknown {
    return {
      prototype: Object.getPrototypeOf(table) === null ? 'null' : 'other',
      extensible: Object.isExtensible(table),
      properties: Object.entries(Object.getOwnPropertyDescriptors(table)).map(([name, descriptor]) => [
        name,
        { writable: descriptor.writable, enumerable: descriptor.enumerable, configurable: descriptor.configurable },
        typeof descriptor.value === 'object' && descriptor.value !== null ? shapeOf(descriptor.value as object) : descriptor.value
      ])
    }
  }

  it('is Node\'s Linux table, key for key and attribute for attribute, on a Linux host', () => {
    if (process.platform !== 'linux') return
    expect(shapeOf(os.constants)).toEqual(shapeOf(nodeOs.constants))
    expect(Object.keys(os.constants)).toEqual(Object.keys(nodeOs.constants))
  })

  it('holds the values of Linux x64 on any host', () => {
    expect(os.constants.signals.SIGINT).toBe(2)
    expect(os.constants.signals.SIGTERM).toBe(15)
    expect(os.constants.signals.SIGKILL).toBe(9)
    expect(os.constants.signals.SIGCHLD).toBe(17)
    expect(os.constants.errno.ENOENT).toBe(2)
    expect(os.constants.errno.EADDRINUSE).toBe(98)
    expect(os.constants.errno.EWOULDBLOCK).toBe(os.constants.errno.EAGAIN)
    expect(os.constants.priority).toEqual(expect.objectContaining({ PRIORITY_LOW: 19, PRIORITY_NORMAL: 0, PRIORITY_HIGHEST: -20 }))
    expect(os.constants.dlopen.RTLD_LAZY).toBe(1)
    expect(os.constants.UV_UDP_REUSEADDR).toBe(4)
    expect(Object.keys(os.constants)).toEqual(['UV_UDP_REUSEADDR', 'dlopen', 'errno', 'signals', 'priority'])
    expect(Object.keys(os.constants.signals)).toHaveLength(33)
    expect(Object.keys(os.constants.errno)).toHaveLength(79)
  })

  it('agrees with the errno numbers node-errors.ts and the flat `constants` module use', async () => {
    const { default: flat } = await import('../constants.js')
    for (const group of ['errno', 'signals', 'priority', 'dlopen'] as const) {
      for (const [name, value] of Object.entries(os.constants[group])) expect([group, name, flat[name]]).toEqual([group, name, value])
    }
  })

  it('is built as Node builds it: null prototypes, read-only numbers, groups that can be replaced on the table', () => {
    expect(Object.getPrototypeOf(os.constants)).toBeNull()
    expect(Object.getPrototypeOf(os.constants.signals)).toBeNull()
    expect(Object.getOwnPropertyDescriptor(os.constants.signals, 'SIGINT')).toEqual({ value: 2, writable: false, enumerable: true, configurable: false })
    expect(Object.getOwnPropertyDescriptor(os.constants, 'UV_UDP_REUSEADDR')).toEqual({ value: 4, writable: false, enumerable: true, configurable: false })
    expect(Object.getOwnPropertyDescriptor(os.constants, 'errno')).toEqual(expect.objectContaining({ writable: true, enumerable: true, configurable: true }))
    expect(() => { (os.constants.signals as Record<string, number>).SIGINT = 99 }).toThrow(TypeError)
    expect(os.constants.signals.SIGINT).toBe(2)
    expect(Object.isFrozen(os.constants)).toBe(Object.isFrozen(nodeOs.constants))
  })

  it('is the same table as the named export, and `os.constants` and `os.devNull` carry Node\'s attributes', () => {
    expect(os.constants).toBe(constants)
    expect(Object.getOwnPropertyDescriptor(os, 'constants')).toEqual(expect.objectContaining({ writable: false, enumerable: true, configurable: false }))
    expect(Object.getOwnPropertyDescriptor(os, 'devNull')).toEqual({ value: '/dev/null', writable: false, enumerable: true, configurable: true })
  })

  // Node defines all three read-only: an assignment throws in strict code and changes nothing.
  it.each(['EOL', 'constants', 'devNull'] as const)('os.%s has the attributes Node gives it, and an assignment to it is refused', (name) => {
    const attributes = (descriptor: PropertyDescriptor | undefined): object =>
      ({ writable: descriptor?.writable, enumerable: descriptor?.enumerable, configurable: descriptor?.configurable })
    expect(attributes(Object.getOwnPropertyDescriptor(os, name))).toEqual(attributes(Object.getOwnPropertyDescriptor(nodeOs, name)))
    expect(Object.keys(os)).toContain(name)
    const before = os[name]
    expect(() => { (os as Record<string, unknown>)[name] = 'x' }).toThrow(TypeError)
    expect(os[name]).toBe(before)
  })

  it('devNull is the Linux path whatever the host', () => {
    expect(os.devNull).toBe('/dev/null')
    expect(devNull).toBe('/dev/null')
    if (process.platform === 'linux') expect(os.devNull).toBe(nodeOs.devNull)
  })
})

describe('os placeholders have the shapes Node answers', () => {
  it('loadavg() is three numbers and `toFixed` works on the first, as on every system', () => {
    expect(os.loadavg()).toEqual([0, 0, 0])
    expect(os.loadavg()[0]!.toFixed(2)).toBe('0.00')
    expect(os.loadavg()).not.toBe(os.loadavg())
  })

  it('memory is the heap limit and what is left of it, finite and in order', () => {
    vi.stubGlobal('performance', { memory: { jsHeapSizeLimit: 4_000_000_000, usedJSHeapSize: 1_000_000_000 } })
    try {
      expect([os.totalmem(), os.freemem()]).toEqual([4_000_000_000, 3_000_000_000])
    } finally { vi.unstubAllGlobals() }
    vi.stubGlobal('performance', {})
    vi.stubGlobal('navigator', { deviceMemory: 8 })
    try {
      expect([os.totalmem(), os.freemem()]).toEqual([8 * 2 ** 30, 8 * 2 ** 30])
    } finally { vi.unstubAllGlobals() }
  })

  it('networkInterfaces() holds `lo` alone', () => {
    expect(Object.keys(os.networkInterfaces())).toEqual(['lo'])
  })

  it('networkInterfaces() answers for `lo` entry for entry what Linux does', ({ skip }) => {
    const theirs = nodeOs.networkInterfaces()['lo']
    skip(theirs === undefined || !theirs.some((entry) => entry.family === 'IPv6'), 'this machine has no IPv6 loopback to compare with')
    expect(os.networkInterfaces()['lo']).toEqual(theirs)
  })

  it('release() is a kernel release, not the browser\'s version text', () => {
    expect(os.release()).toMatch(/^\d+\.\d+\.\d+/)
  })
})
