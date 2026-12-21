// The page's `process` as an EventEmitter. Node's process inherits `EventEmitter.prototype`, and every listener
// call is held to a Node `EventEmitter` given the same calls: the order, the `newListener` and `removeListener`
// events, `once` wrappers, `prepend`, the checks and the errors. What only `process` has (the layout of `_events` at
// start, the listeners Node registers, the warning's wording) is held to what Node 24.11.1 measured.

import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type ShimProcess } from '../globals.js'

function install (): ShimProcess {
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  return target.process as ShimProcess
}

type Emitter = Pick<EventEmitter, 'on' | 'once' | 'off' | 'prependListener' | 'prependOnceListener' | 'removeAllListeners' | 'emit' | 'listeners' | 'rawListeners' | 'listenerCount' | 'eventNames' | 'setMaxListeners' | 'getMaxListeners' | 'addListener' | 'removeListener'>

/** What a throw looked like, comparably. */
function thrown (run: () => unknown): string {
  try {
    run()
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return `${name} ${String(code)} ${message}`
  }
  return 'did not throw'
}

/** One script of listener calls, run against an emitter; the log says what every call returned and every listener saw. */
function exercise (emitter: Emitter): string[] {
  const log: string[] = []
  const note = (...parts: unknown[]): void => { log.push(parts.map(String).join(' ')) }
  const a = function (this: unknown, ...args: unknown[]): void { note('a', this === emitter, ...args) }
  const b = (...args: unknown[]): void => { note('b', ...args) }
  const c = (): void => { note('c') }
  const sym = Symbol('s')
  const watch = (event: unknown): boolean => String(event).startsWith('x') || event === sym
  emitter.on('newListener', (event: string | symbol, listener: unknown) => { if (watch(event)) note('newListener', String(event), listener === a ? 'a' : listener === b ? 'b' : listener === c ? 'c' : 'other') })
  emitter.on('removeListener', (event: string | symbol, listener: unknown) => { if (watch(event)) note('removeListener', String(event), listener === a ? 'a' : listener === b ? 'b' : listener === c ? 'c' : 'other') })

  note('on returns the emitter', emitter.on('x1', a) === emitter)
  emitter.once('x1', b)
  emitter.prependListener('x1', c)
  emitter.prependOnceListener('x1', c)
  note('listeners', emitter.listeners('x1').map((listener) => listener === a ? 'a' : listener === b ? 'b' : listener === c ? 'c' : 'other'))
  note('raw wrappers', emitter.rawListeners('x1').map((listener) => (listener as { listener?: unknown }).listener === undefined ? 'plain' : 'wrapped'))
  note('counts', emitter.listenerCount('x1'), emitter.listenerCount('x1', a), emitter.listenerCount('x1', c), emitter.listenerCount('x1', b), emitter.listenerCount('nothing'))
  note('emit', emitter.emit('x1', 1, 2))
  note('emit again', emitter.emit('x1', 3))
  note('counts after', emitter.listenerCount('x1'), emitter.listeners('x1').length)
  emitter.off('x1', c)
  note('after off', emitter.listenerCount('x1'), emitter.emit('x1', 4))
  emitter.removeListener('x1', a)
  emitter.removeListener('x1', a)
  note('after removing twice', emitter.listenerCount('x1'), emitter.emit('x1'), emitter.eventNames().filter(watch))

  // A listener that removes itself, and one added, while an event runs: the run is over the listeners it began with.
  const selfRemoving = (): void => { note('self'); emitter.off('x2', selfRemoving); emitter.on('x2', c) }
  emitter.on('x2', selfRemoving)
  emitter.on('x2', b)
  emitter.emit('x2')
  emitter.emit('x2')
  emitter.on(sym, b)
  note('names', emitter.eventNames().filter(watch).map(String))
  emitter.removeAllListeners('x2')
  note('after removeAllListeners(x2)', emitter.eventNames().filter(watch).map(String), emitter.emit('x2'))

  // Checks.
  note(thrown(() => emitter.on('x3', 1 as never)))
  note(thrown(() => emitter.on('x3', undefined as never)))
  note(thrown(() => emitter.once('x3', 'listener' as never)))
  note(thrown(() => emitter.off('x3', {} as never)))
  note(thrown(() => emitter.prependListener('x3', null as never)))
  note(thrown(() => emitter.setMaxListeners(-1)))
  note(thrown(() => emitter.setMaxListeners('a' as never)))
  note(thrown(() => emitter.setMaxListeners(NaN)))
  note(thrown(() => emitter.setMaxListeners(undefined as never)))
  note('setMaxListeners returns', emitter.setMaxListeners(20) === emitter, emitter.getMaxListeners())
  emitter.setMaxListeners(Infinity)
  note('infinite', emitter.getMaxListeners())

  // 'error' with no listener throws what was emitted.
  const failure = new Error('boom')
  try { emitter.emit('error', failure) } catch (error) { note('error thrown is the error', error === failure) }
  note(thrown(() => emitter.emit('error', 'text')))
  note(thrown(() => emitter.emit('error')))
  emitter.on('error', (error) => { note('error listener', (error as Error).message) })
  note('error emit', emitter.emit('error', failure))

  // A throwing listener stops the run and the throw reaches the caller.
  emitter.on('x4', () => { throw new Error('inner') })
  emitter.on('x4', c)
  note(thrown(() => emitter.emit('x4')))
  return log
}

describe('process as an EventEmitter', () => {
  it('answers every call as a Node EventEmitter given the same calls does', () => {
    expect(exercise(install() as unknown as Emitter)).toEqual(exercise(new EventEmitter()))
  })

  it('has every name EventEmitter.prototype has, with the arity Node gives it', () => {
    const process = install() as unknown as Record<string, unknown>
    for (const name of Object.getOwnPropertyNames(EventEmitter.prototype)) {
      if (name === 'constructor') continue
      expect(name in process, name).toBe(true)
      const inherited = (EventEmitter.prototype as unknown as Record<string, unknown>)[name]
      if (typeof inherited === 'function') {
        expect(typeof process[name], name).toBe('function')
        expect((process[name] as () => void).length, `${name}.length`).toBe(inherited.length)
      } else {
        // The three data members of the layout: Node's process has them as its own.
        expect(Object.getOwnPropertyNames(process), name).toContain(name)
      }
    }
  })

  it('keeps Node\'s layout at start: a null-prototype `_events` holding the three listeners Node registers, `_maxListeners` undefined', () => {
    const process = install()
    expect(Object.getPrototypeOf(process._events)).toBeNull()
    expect(Object.keys(process._events)).toEqual(['newListener', 'removeListener', 'warning'])
    expect(process._eventsCount).toBe(3)
    expect(process._maxListeners).toBeUndefined()
    expect(process.getMaxListeners()).toBe(10)
    // Node 24.11.1: two listeners on newListener and on removeListener (one follows 'multipleResolves', one the signals), one on warning.
    expect([process.listenerCount('newListener'), process.listenerCount('removeListener'), process.listenerCount('warning')]).toEqual([2, 2, 1])
    expect(process.eventNames()).toEqual(['newListener', 'removeListener', 'warning'])
  })

  it('keeps `_events` and `_eventsCount` as Node does: a function for one listener, an array for two, an event gone with its last', () => {
    const process = install()
    const first = (): void => {}
    const second = (): void => {}
    process.on('x', first)
    expect(process._events['x']).toBe(first)
    expect(process._eventsCount).toBe(4)
    process.on('x', second)
    expect(process._events['x']).toEqual([first, second])
    expect(process._eventsCount).toBe(4)
    process.once('y', first)
    const wrapper = process._events['y'] as unknown as { listener: unknown }
    expect(typeof wrapper).toBe('function')
    expect(wrapper.listener).toBe(first)
    expect(process.listeners('y')).toEqual([first])
    process.off('x', first)
    expect(process._events['x']).toBe(second)
    process.off('x', second)
    expect(Object.keys(process._events)).toEqual(['newListener', 'removeListener', 'warning', 'y'])
    expect(process._eventsCount).toBe(4)
    process.setMaxListeners(20)
    expect(process._maxListeners).toBe(20)
    process.removeAllListeners()
    expect(Object.keys(process._events)).toEqual([])
    expect(process._eventsCount).toBe(0)
    expect(Object.getPrototypeOf(process._events)).toBeNull()
  })

  it('refuses to listen for a signal Node cannot catch, adding nothing, and for no other', () => {
    const process = install()
    for (const name of ['SIGKILL', 'SIGSTOP']) {
      let error: (Error & { code?: string, errno?: number, syscall?: string }) | undefined
      try { process.on(name, () => {}) } catch (caught) { error = caught as typeof error }
      expect([error?.message, error?.code, error?.errno, error?.syscall], name).toEqual(['uv_signal_start EINVAL', 'EINVAL', -22, 'uv_signal_start'])
      expect(process.listenerCount(name)).toBe(0)
    }
    expect(() => process.on('SIGUSR2', () => {})).not.toThrow()
    expect(() => process.on('SIGNOTASIGNAL', () => {})).not.toThrow()
  })

  it('warns once, as Node does, when an event has more listeners than the maximum, naming [process]', async () => {
    const process = install()
    const warnings: Array<Error & { emitter?: unknown, type?: unknown, count?: unknown }> = []
    process.stderr.write = (() => true) as typeof process.stderr.write
    process.on('warning', (warning) => { warnings.push(warning as Error) })
    process.setMaxListeners(1)
    process.on('x', () => {})
    process.on('x', () => {})
    process.on('x', () => {})
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Node 24.11.1 emits one 'warning' for the event, an Error named for it, carrying the emitter, the event and the count.
    expect(warnings).toHaveLength(1)
    expect([warnings[0]?.name, warnings[0]?.message, warnings[0]?.emitter === process, warnings[0]?.type, warnings[0]?.count]).toEqual([
      'MaxListenersExceededWarning',
      'Possible EventEmitter memory leak detected. 2 x listeners added to [process]. MaxListeners is 1. Use emitter.setMaxListeners() to increase limit',
      true, 'x', 2
    ])
  })

  it('prints the line Node\'s warning listener prints for any warning: its code and detail, the hint on the first only, nothing for a value that is no error', async () => {
    const process = install()
    const written: string[] = []
    process.stderr.write = ((text: string) => { written.push(text); return true }) as typeof process.stderr.write
    process.emit('warning', Object.assign(new Error('careful'), { name: 'DeprecationWarning', code: 'DEP0000', detail: 'more' }))
    process.emit('warning', new Error('again'))
    process.emit('warning', 'not an error')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(written).toEqual([
      `(node:${process.pid}) [DEP0000] DeprecationWarning: careful\nmore\n(Use \`node --trace-deprecation ...\` to show where the warning was created)\n`,
      `(node:${process.pid}) Error: again\n`
    ])
  })

  it('runs a listener once even when it removes itself or another from inside', () => {
    const process = install()
    const seen: string[] = []
    const other = (): void => { seen.push('other') }
    process.once('x', () => { seen.push('once'); process.off('x', other) })
    process.on('x', other)
    process.emit('x')
    process.emit('x')
    expect(seen).toEqual(['once', 'other'])
  })

  it('emits \'error\' to a listener, and throws the error, or Node\'s ERR_UNHANDLED_ERROR for a value that is not one, with none', () => {
    const process = install()
    const failure = new Error('boom')
    expect(() => process.emit('error', failure)).toThrow(failure)
    expect(() => process.emit('error', 'text')).toThrow(expect.objectContaining({ code: 'ERR_UNHANDLED_ERROR', message: 'Unhandled error. (\'text\')', context: 'text' }))
    const listener = vi.fn()
    process.on('error', listener)
    expect(process.emit('error', failure)).toBe(true)
    expect(listener).toHaveBeenCalledExactlyOnceWith(failure)
  })
})
