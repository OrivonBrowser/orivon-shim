// The process surface beyond nextTick/emitWarning (globals.test.ts), the
// `global` alias, setImmediate over MessageChannel, and where an uncaught
// callback error goes when no reporter is passed: the page's own.

import { describe, expect, it, vi } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../globals.js'
import { NODE_BUILTIN_EXPORTS } from '../node-builtin-exports.js'

function install (target: GlobalsTarget = {}): GlobalsTarget & { process: NonNullable<GlobalsTarget['process']> } {
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  if (target.process === undefined) throw new Error('setup failed')
  return target as GlobalsTarget & { process: NonNullable<GlobalsTarget['process']> }
}

describe('global', () => {
  it('is the target itself, installed as a replaceable property', () => {
    const target = install()
    expect(target.global).toBe(target)
    expect(Object.getOwnPropertyDescriptor(target, 'global')).toMatchObject({ writable: true, configurable: true, enumerable: true })
  })
})

describe('process fields', () => {
  // d-0594: apps are Node-shaped, so the fields a library reads to pick its Node path say Node.
  it('answers the fields libraries read as Node does', () => {
    const { process } = install()
    expect(process.versions).toEqual(NODE_IDENTITY.versions)
    expect(Object.keys(process.versions)).toHaveLength(27)
    expect(process.versions['node']).toBe(NODE_BUILTIN_EXPORTS.nodeVersion)
    expect(process.argv).toEqual([])
    expect(process.execArgv).toEqual([])
    expect(process.execPath).toBe('/usr/local/bin/node')
    expect(process.pid).toBeGreaterThan(0)
    expect(process.title).toBe('node')
    expect(process.arch).toBe('x64')
    expect(process.release).toEqual({
      name: 'node',
      lts: 'Krypton',
      sourceUrl: `https://nodejs.org/download/release/v${NODE_BUILTIN_EXPORTS.nodeVersion}/node-v${NODE_BUILTIN_EXPORTS.nodeVersion}.tar.gz`,
      headersUrl: `https://nodejs.org/download/release/v${NODE_BUILTIN_EXPORTS.nodeVersion}/node-v${NODE_BUILTIN_EXPORTS.nodeVersion}-headers.tar.gz`
    })
    expect(Object.keys(process.release)).toEqual(['name', 'lts', 'sourceUrl', 'headersUrl'])
    expect(process.umask()).toBe(0o022)
  })

  it('reads an umask given as an octal string, returns a number, and refuses what Node refuses', () => {
    const { process } = install()
    const umask = process.umask as (mask?: unknown) => number
    expect(umask('077')).toBe(0o022)
    expect(umask()).toBe(0o077)
    expect(umask(0o1022)).toBe(0o077)
    expect(umask()).toBe(0o022)
    for (const [value, code] of [['8', 'ERR_INVALID_ARG_VALUE'], ['', 'ERR_INVALID_ARG_VALUE'], ['0o77', 'ERR_INVALID_ARG_VALUE'], [-1, 'ERR_OUT_OF_RANGE'], [1.5, 'ERR_OUT_OF_RANGE'], [2 ** 32, 'ERR_OUT_OF_RANGE'], [null, 'ERR_INVALID_ARG_TYPE'], [{}, 'ERR_INVALID_ARG_TYPE']] as const) {
      expect(() => umask(value)).toThrow(expect.objectContaining({ code }))
    }
    expect(umask()).toBe(0o022)
  })

  it('reports the Node version the shim\'s surface is measured against, as Node writes it', () => {
    const { process } = install()
    expect(process.version).toBe(`v${NODE_BUILTIN_EXPORTS.nodeVersion}`)
    expect(process.version).toMatch(/^v\d+\.\d+\.\d+$/)
  })

  it('has no browser flag, so a library guarding on process.browser takes its Node path', () => {
    const { process } = install()
    expect('browser' in process).toBe(false)
    expect((process as unknown as { browser?: unknown }).browser).toBeUndefined()
  })

  it('reports no Electron or Chrome version: those belong to an Electron port\'s own build', () => {
    const { process } = install()
    expect(process.versions['electron']).toBeUndefined()
    expect(process.versions['chrome']).toBeUndefined()
    expect((process as unknown as { type?: unknown }).type).toBeUndefined()
  })

  it('stringifies as Node\'s process does, which is how detect-node-style checks find it', () => {
    const { process } = install()
    expect(Object.prototype.toString.call(process)).toBe('[object process]')
  })

  it('hrtime is monotonic, takes a previous reading, and has a bigint form', () => {
    const { process } = install()
    const first = process.hrtime()
    const delta = process.hrtime(first)
    expect(delta[0]).toBeGreaterThanOrEqual(0)
    expect(delta[1]).toBeGreaterThanOrEqual(0)
    expect(delta[1]).toBeLessThan(1e9)
    expect(typeof process.hrtime.bigint()).toBe('bigint')
    expect(process.uptime()).toBeGreaterThan(0)
    expect(typeof process.memoryUsage().heapUsed).toBe('number')
  })

  it('stdout and stderr write a line to the console', () => {
    const { process } = install()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      expect(process.stdout.write('hello\n')).toBe(true)
      expect(log).toHaveBeenCalledWith('hello')
    } finally {
      log.mockRestore()
    }
    expect(process.stderr.fd).toBe(2)
    // Node leaves isTTY unset on a stream that is not a terminal, so `if (process.stdout.isTTY)` reads undefined.
    expect(process.stdout.isTTY).toBeUndefined()
    expect(process.stderr.isTTY).toBeUndefined()
  })

  it('exit emits \'exit\' and then throws a named error', () => {
    const { process } = install()
    const onExit = vi.fn()
    process.on('exit', onExit)
    expect(() => process.exit(3)).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'process.exit', code: 'ERR_ORIVON_PROCESS_EXIT', reason: 'not-applicable' }))
    expect(onExit).toHaveBeenCalledExactlyOnceWith(3)
    expect(process.exitCode).toBe(3)
  })
})

// Node's own sequence: the code, the 'exit' event once while `_exiting` is true, then `reallyExit` with the code the
// listeners left, which on a page is the throw.
describe('ending the program', () => {
  it('runs the \'exit\' listeners once with the code, `_exiting` true meanwhile, and ends with the code a listener sets', () => {
    const { process } = install()
    const seen: unknown[] = []
    process.on('exit', (code) => { seen.push(['exit', code, process._exiting]); process.exitCode = 9 })
    const really = vi.spyOn(process, 'reallyExit')
    expect(process._exiting).toBe(false)
    expect(() => process.exit(4)).toThrow(/cannot end its own process/)
    expect(seen).toEqual([['exit', 4, true]])
    expect(really).toHaveBeenCalledExactlyOnceWith(9)
    // A listener that calls exit() again does not start a second round; the event is emitted once.
    expect(() => process.exit()).toThrow(/process\.exit\(9\)/)
    expect(seen).toHaveLength(1)
    expect(process.exitCode).toBe(9)
  })

  it('exit() with no argument ends with the code already set, and with 0 when none is', () => {
    const first = install().process
    expect(() => first.exit()).toThrow(/process\.exit\(0\)/)
    const second = install().process
    second.exitCode = 5
    expect(() => second.exit()).toThrow(/process\.exit\(5\)/)
    const third = install().process
    third.exitCode = 5
    expect(() => third.exit(undefined)).toThrow(/process\.exit\(0\)/)
    expect(third.exitCode).toBeUndefined()
  })

  it('exitCode takes an integer or the text of one, nothing or null clear it, and anything else is Node\'s own error', () => {
    const { process } = install()
    process.exitCode = 2
    expect(process.exitCode).toBe(2)
    process.exitCode = '4' as unknown as number
    expect(process.exitCode).toBe(4)
    process.exitCode = 2 ** 40
    expect(process.exitCode).toBe(0)
    process.exitCode = null as unknown as undefined
    expect(process.exitCode).toBeUndefined()
    process.exitCode = 7
    expect(() => { process.exitCode = 1.5 }).toThrow(expect.objectContaining({ code: 'ERR_OUT_OF_RANGE', message: 'The value of "code" is out of range. It must be an integer. Received 1.5' }))
    expect(() => { process.exitCode = 'x' as unknown as number }).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "code" argument must be of type number. Received type string (\'x\')' }))
    expect(() => { process.exitCode = true as unknown as number }).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    // A refused value leaves the code as it was.
    expect(process.exitCode).toBe(7)
    expect(() => process.exit('x' as unknown as number)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
  })

  it('reallyExit and abort end without the event, and abort says what Node says: no exit, then SIGABRT', () => {
    const { process } = install()
    const onExit = vi.fn()
    process.on('exit', onExit)
    expect(() => process.reallyExit(5)).toThrow(expect.objectContaining({ api: 'process.exit', message: expect.stringContaining('process.exit(5)') as unknown }))
    expect(() => process.abort()).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'process.abort', reason: 'not-applicable' }))
    expect(onExit).not.toHaveBeenCalled()
    expect(process._exiting).toBe(false)
  })

  it('a realm that can end its program is handed the code, or the signal, and does not throw the refusal', () => {
    const { process } = install()
    const ended: unknown[] = []
    class Stop extends Error {}
    const host = (process.reallyExit as unknown as Record<symbol, { end?: (code: number | null, signal: string | null) => never }>)[Symbol.for('orivon.process.host')]
    if (host === undefined) throw new Error('the realm hook is missing')
    host.end = (code, signal) => { ended.push([code, signal]); throw new Stop() }
    expect(() => process.exit(300)).toThrow(Stop)
    expect(() => process.abort()).toThrow(Stop)
    expect(() => process.kill(process.pid, 'SIGTERM')).toThrow(Stop)
    expect(ended).toEqual([[300, null], [null, 'SIGABRT'], [null, 'SIGTERM']])
  })
})

describe('process.chdir and the realm hook', () => {
  it('tells the realm each directory the process moves to, resolved, and nothing when chdir refuses', () => {
    const { process } = install()
    const host = (process.reallyExit as unknown as Record<symbol, { directoryChanged?: (directory: string) => void }>)[Symbol.for('orivon.process.host')]
    if (host === undefined) throw new Error('the realm hook is missing')
    const moved: string[] = []
    host.directoryChanged = (directory) => { moved.push(directory) }
    process.chdir('sub')
    process.chdir('../other')
    expect(() => process.chdir('/outside')).toThrow(expect.objectContaining({ code: 'EACCES' }))
    expect(moved).toEqual([`${VIRTUAL_ROOT}/sub`, `${VIRTUAL_ROOT}/other`])
    expect(process.cwd()).toBe(`${VIRTUAL_ROOT}/other`)
  })
})

describe('process as an event emitter', () => {
  it('on/once/off/emit behave as EventEmitter\'s do', () => {
    const { process } = install()
    const always = vi.fn()
    const once = vi.fn()
    process.on('custom', always).once('custom', once)
    expect(process.listenerCount('custom')).toBe(2)
    expect(process.emit('custom', 1)).toBe(true)
    expect(process.emit('custom', 2)).toBe(true)
    expect(always).toHaveBeenCalledTimes(2)
    expect(once).toHaveBeenCalledExactlyOnceWith(1)
    process.off('custom', always)
    expect(process.emit('custom')).toBe(false)
  })

  it('keeps its listeners in `_events`, and `prependListener` puts one first', () => {
    const { process } = install()
    const order: string[] = []
    const last = (): void => { order.push('last') }
    const first = (): void => { order.push('first') }
    process.on('custom', last)
    process.prependListener('custom', first)
    expect(process._events['custom']).toEqual([first, last])
    expect(process.eventNames()).toContain('custom')
    process.emit('custom')
    expect(order).toEqual(['first', 'last'])
  })

  it('an \'uncaughtException\' listener receives a nextTick error instead of the page', async () => {
    const pageReportError = vi.fn()
    const { process } = install({ reportError: pageReportError })
    const handler = vi.fn()
    process.on('uncaughtException', handler)
    const boom = new Error('boom')
    process.nextTick(() => { throw boom })
    await new Promise<void>((resolve) => { process.nextTick(resolve) })
    expect(handler).toHaveBeenCalledWith(boom, 'uncaughtException')
    expect(pageReportError).not.toHaveBeenCalled()
  })

  it('every \'uncaughtException\' listener is called, in the order of the emitter, and a once listener only for the first error', async () => {
    const pageReportError = vi.fn()
    const { process } = install({ reportError: pageReportError })
    const order: string[] = []
    process.on('uncaughtException', () => { order.push('second') })
    process.prependListener('uncaughtException', () => { order.push('first') })
    process.prependOnceListener('uncaughtException', () => { order.push('once') })
    process.nextTick(() => { throw new Error('one') })
    process.nextTick(() => { throw new Error('two') })
    await vi.waitFor(() => { expect(order).toHaveLength(5) })
    expect(order).toEqual(['once', 'first', 'second', 'first', 'second'])
    expect(pageReportError).not.toHaveBeenCalled()
    // With the listeners gone the page's own report gets the next one.
    process.removeAllListeners('uncaughtException')
    process.nextTick(() => { throw new Error('three') })
    await vi.waitFor(() => { expect(pageReportError).toHaveBeenCalledTimes(1) })
  })
})

describe('with no reporter passed', () => {
  // The preload passes none, so the page's own reportError is what fires
  // window 'error' for the app's own handlers, not the preload's console.
  it('a nextTick or setImmediate error goes to the page\'s own reportError', async () => {
    const pageReportError = vi.fn()
    const target = install({ reportError: pageReportError })
    const tickError = new Error('tick')
    const immediateError = new Error('immediate')
    target.process.nextTick(() => { throw tickError })
    target.setImmediate?.(() => { throw immediateError })
    await vi.waitFor(() => { expect(pageReportError).toHaveBeenCalledTimes(2) })
    expect(pageReportError).toHaveBeenNthCalledWith(1, tickError)
    expect(pageReportError).toHaveBeenNthCalledWith(2, immediateError)
  })

  it('a warning prints on stderr as Node prints it, and every \'warning\' listener hears it too', async () => {
    const { process } = install()
    const written: string[] = []
    process.stderr.write = (chunk: unknown): boolean => { written.push(String(chunk)); return true }
    process.emitWarning('first')
    await vi.waitFor(() => { expect(written).toHaveLength(1) })
    expect(written[0]).toMatch(/^\(node:\d+\) Warning: first\n/)
    const listener = vi.fn()
    process.on('warning', listener)
    process.emitWarning('second')
    await vi.waitFor(() => { expect(listener).toHaveBeenCalledOnce() })
    expect(written).toHaveLength(2)
    expect(written[1]).toMatch(/^\(node:\d+\) Warning: second\n/)
  })

  it('the \'warning\' listener Node registers prints an emitted warning on stderr, and an app\'s own listener runs beside it', () => {
    const { process } = install()
    const printed = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const listener = vi.fn()
      process.on('warning', listener)
      const warning = Object.assign(new Error('careful'), { name: 'Warning' })
      expect(process.emit('warning', warning)).toBe(true)
      expect(listener).toHaveBeenCalledExactlyOnceWith(warning)
      expect(printed).toHaveBeenCalledExactlyOnceWith(`(node:${process.pid}) Warning: careful\n(Use \`node --trace-warnings ...\` to show where the warning was created)`)
    } finally {
      printed.mockRestore()
    }
  })
})

describe('setImmediate over MessageChannel', () => {
  it('never schedules through setTimeout, so no timer clamp applies', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    try {
      const target = install()
      const ran = vi.fn()
      target.setImmediate?.(ran)
      await vi.waitFor(() => { expect(ran).toHaveBeenCalled() })
      expect(setTimeoutSpy).not.toHaveBeenCalled()
    } finally {
      setTimeoutSpy.mockRestore()
    }
  })

  it('runs callbacks in the order they were queued, one task each', async () => {
    const target = install()
    const order: number[] = []
    for (const n of [1, 2, 3]) target.setImmediate?.(() => order.push(n))
    await vi.waitFor(() => { expect(order).toEqual([1, 2, 3]) })
  })
})
