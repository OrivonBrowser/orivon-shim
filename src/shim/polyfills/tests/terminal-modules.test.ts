// tty, readline, perf_hooks and console: what each answers at load, and what
// refuses by name.

import { once } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { OrivonShimError } from '../../errors.js'
import consoleModule, * as consoleNamespace from '../console.js'
import perfHooks, { performance } from '../perf-hooks.js'
import readline from '../readline.js'
import tty, * as ttyNamespace from '../tty.js'

describe('tty', () => {
  it('has no terminal: isatty is false for every descriptor', () => {
    expect(tty.isatty(0)).toBe(false)
    expect(tty.isatty(1)).toBe(false)
    expect(tty.isatty(2)).toBe(false)
    expect(ttyNamespace.isatty(99)).toBe(false)
  })

  it('throws what Node throws for a descriptor that is no terminal, which every descriptor of a page is', () => {
    const initFailed = { name: 'SystemError', code: 'ERR_TTY_INIT_FAILED', message: 'TTY initialization failed: uv_tty_init returned EINVAL (invalid argument)' }
    expect(() => new tty.ReadStream(0)).toThrow(expect.objectContaining(initFailed))
    expect(() => new ttyNamespace.WriteStream(1)).toThrow(expect.objectContaining(initFailed))
    expect(() => tty.WriteStream(2)).toThrow(expect.objectContaining(initFailed))
    try { new tty.ReadStream(99) } catch (error) { expect((error as { info: unknown }).info).toEqual({ errno: -22, code: 'EINVAL', message: 'invalid argument', syscall: 'uv_tty_init' }) }
  })

  it('throws a RangeError for a descriptor that is no non-negative integer', () => {
    const invalidFd = (value: string): unknown => expect.objectContaining({ name: 'RangeError', code: 'ERR_INVALID_FD', message: `"fd" must be a positive integer: ${value}` })
    expect(() => new (tty.ReadStream as unknown as new (fd?: unknown) => unknown)()).toThrow(invalidFd('undefined'))
    expect(() => new tty.WriteStream('x' as unknown as number)).toThrow(invalidFd('x'))
    expect(() => new tty.WriteStream(-1)).toThrow(invalidFd('-1'))
    expect(() => new tty.ReadStream(1.5)).toThrow(invalidFd('1.5'))
    expect(() => tty.ReadStream(null as unknown as number)).toThrow(invalidFd('null'))
  })

  it('refuses a member it does not have when called, never when read', () => {
    const other = (tty as unknown as Record<string, () => void>).getWindowSize
    expect(() => other).not.toThrow()
    expect(() => other!()).toThrow(/tty\.getWindowSize/)
  })
})

describe('readline', () => {
  it('loads, and createInterface returns an Interface over a stream with no terminal', () => {
    const input = new PassThrough()
    const rl = readline.createInterface({ input, output: new PassThrough() })
    expect(rl).toBeInstanceOf(readline.Interface)
    expect(rl.terminal).toBe(false)
    expect(rl.getPrompt()).toBe('> ')
    rl.close()
  })

  it('reads the lines of the stream it is given', async () => {
    const input = new PassThrough()
    const rl = readline.createInterface({ input })
    const lines: string[] = []
    rl.on('line', (line: string) => lines.push(line))
    input.end('one\ntwo\r\nthree')
    await once(rl, 'close')
    expect(lines).toEqual(['one', 'two', 'three'])
  })
})

describe('perf_hooks', () => {
  it('is the platform performance', () => {
    expect(performance).toBe(globalThis.performance)
    expect(perfHooks.performance).toBe(globalThis.performance)
    expect(typeof perfHooks.performance.now()).toBe('number')
    expect(perfHooks.PerformanceObserver).toBe(globalThis.PerformanceObserver)
  })

  it('answers monitorEventLoopDelay with a histogram that fills while it is enabled', async () => {
    const delay = perfHooks.monitorEventLoopDelay({ resolution: 1 })
    expect(delay.count).toBe(0)
    expect(delay.enable()).toBe(true)
    expect(delay.enable()).toBe(false)
    // However slow the runner is, one sample is what the timer owes: wait for it, and for no number of them.
    while (delay.count < 1) await new Promise((resolve) => setTimeout(resolve, 5))
    expect(delay.disable()).toBe(true)
    expect(delay.disable()).toBe(false)
    const recorded = delay.count
    expect(recorded).toBeGreaterThanOrEqual(1)
    expect(delay.min).toBeGreaterThan(0)
    expect(delay.max).toBeGreaterThanOrEqual(delay.min)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(delay.count).toBe(recorded)
  })

  it('answers createHistogram, the constants and the platform classes, none of which refuse', () => {
    const histogram = perfHooks.createHistogram()
    histogram.record(123456)
    expect(histogram.max).toBe(123519)
    expect(perfHooks.constants.NODE_PERFORMANCE_GC_MAJOR).toBe(4)
    expect(perfHooks.Performance).toBe(globalThis.Performance)
    expect(perfHooks.PerformanceObserverEntryList).toBe(globalThis.PerformanceObserverEntryList)
    expect(perfHooks.PerformanceResourceTiming).toBe(globalThis.PerformanceResourceTiming)
  })
})

describe('console', () => {
  it('is the global console itself', () => {
    expect(consoleModule).toBe(globalThis.console)
  })

  it('named exports forward at call time, so a patched console answers', () => {
    const spy = vi.spyOn(globalThis.console, 'log').mockImplementation(() => {})
    consoleNamespace.log('a', 1)
    expect(spy).toHaveBeenCalledWith('a', 1)
    spy.mockRestore()
  })

  it('exports a Console that writes to the streams it is given, and answers profile as Node answers without an inspector', () => {
    const chunks: string[] = []
    new consoleNamespace.Console({ write: (chunk: string) => { chunks.push(chunk) } }).log('to a stream')
    expect(chunks).toEqual(['to a stream\n'])
    expect(consoleNamespace.profile()).toBeUndefined()
    expect((consoleNamespace as unknown as { profile: () => unknown }).profile).toBeInstanceOf(Function)
  })

  it('has the Console class on the global console, the same one the module exports and require returns', () => {
    expect((globalThis.console as unknown as { Console: unknown }).Console).toBe(consoleNamespace.Console)
    expect((consoleModule as unknown as { Console: unknown }).Console).toBe(consoleNamespace.Console)
    expect(consoleModule).toBe(globalThis.console)
  })
})
