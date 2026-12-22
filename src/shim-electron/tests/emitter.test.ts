import { EventEmitter as NodeEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { EventEmitter } from '../emitter.js'
import { refusingProxy } from '../unimplemented.js'

type Log = unknown[]

/** Runs one script on this package's emitter and on Node's own, and holds the two logs equal: Node is the reference. */
function sameAsNode (script: (emitter: EventEmitter, log: Log) => void): Log {
  const run = (emitter: EventEmitter): Log => {
    const log: Log = []
    try {
      script(emitter, log)
    } catch (error) {
      log.push(['threw', (error as Error).name, (error as Error).message, (error as { code?: string }).code])
    }
    return log
  }
  const ours = run(new EventEmitter())
  expect(ours).toEqual(run(new NodeEmitter() as unknown as EventEmitter))
  return ours
}

describe('EventEmitter, held to Node\'s', () => {
  it('calls the listeners at once, in the order registered, with the arguments and the emitter as this', () => {
    const emitter = new EventEmitter()
    const seen: unknown[] = []
    emitter.on('x', function (this: unknown, ...args: unknown[]) { seen.push(['a', this === emitter, args]) })
    emitter.on('x', (...args: unknown[]) => { seen.push(['b', args]) })
    expect(emitter.emit('x', 1, 2)).toBe(true)
    expect(seen).toEqual([['a', true, [1, 2]], ['b', [1, 2]]])
    expect(emitter.emit('nobody')).toBe(false)
  })

  it('runs a listener added twice two times, and removeListener takes the one added last', () => {
    expect(sameAsNode((emitter, log) => {
      const first = (): void => { log.push('first') }
      const twice = (): void => { log.push('twice') }
      emitter.on('x', twice).on('x', first).on('x', twice)
      emitter.emit('x')
      emitter.removeListener('x', twice)
      emitter.emit('x')
      log.push(emitter.listenerCount('x'))
    })).toEqual(['twice', 'first', 'twice', 'twice', 'first', 2])
  })

  it('once runs one time, is gone before it runs, and off takes it by the function given', () => {
    expect(sameAsNode((emitter, log) => {
      const one = (): void => { log.push(['one', emitter.listenerCount('x')]) }
      const never = (): void => { log.push('never') }
      emitter.once('x', one)
      emitter.once('x', never)
      emitter.off('x', never)
      log.push(emitter.emit('x'), emitter.emit('x'))
    })).toEqual([['one', 0], true, false])
  })

  it('an emit in progress calls the listeners it started with: one added is not called, one removed still is', () => {
    expect(sameAsNode((emitter, log) => {
      const late = (): void => { log.push('late') }
      const removed = (): void => { log.push('removed') }
      emitter.on('x', () => { log.push('first'); emitter.on('x', late); emitter.off('x', removed) })
      emitter.on('x', removed)
      emitter.emit('x')
      emitter.emit('x')
    })).toEqual(['first', 'removed', 'first', 'late'])
  })

  it('a once listener runs one time even when an earlier listener emits the same event again', () => {
    expect(sameAsNode((emitter, log) => {
      let again = true
      emitter.on('x', () => { if (again) { again = false; emitter.emit('x') } })
      emitter.once('x', () => { log.push('once') })
      emitter.emit('x')
    })).toEqual(['once'])
  })

  it('a listener that throws stops the listeners after it, and the error leaves emit', () => {
    expect(sameAsNode((emitter, log) => {
      emitter.on('x', () => { log.push('before') })
      emitter.on('x', () => { throw new RangeError('stop') })
      emitter.on('x', () => { log.push('after') })
      emitter.emit('x')
    })).toEqual(['before', ['threw', 'RangeError', 'stop', undefined]])
  })

  it('an error event nobody listens for throws the error itself', () => {
    const emitter = new EventEmitter()
    const failure = new Error('lost')
    expect(() => emitter.emit('error', failure)).toThrow(failure)
    const heard: unknown[] = []
    emitter.on('error', (error: unknown) => { heard.push(error) })
    expect(emitter.emit('error', failure)).toBe(true)
    expect(heard).toEqual([failure])
  })

  it('an error event with a value that is no Error throws ERR_UNHANDLED_ERROR carrying the value', () => {
    const emitter = new EventEmitter()
    const value = { reason: 'offline' }
    let thrown: (Error & { code?: string, context?: unknown }) | undefined
    try { emitter.emit('error', value) } catch (error) { thrown = error as typeof thrown }
    expect(thrown?.code).toBe('ERR_UNHANDLED_ERROR')
    expect(thrown?.context).toBe(value)
    expect(thrown?.message).toMatch(/^Unhandled error\./)
    expect(sameAsNode((either) => { either.emit('error', 'offline') })).toEqual([['threw', 'Error', "Unhandled error. ('offline')", 'ERR_UNHANDLED_ERROR']])
  })

  it('newListener fires before a listener is added, removeListener after one is removed, each with the function given', () => {
    expect(sameAsNode((emitter, log) => {
      const plain = (): void => {}
      const single = (): void => {}
      const name = (listener: unknown): string => listener === plain ? 'plain' : listener === single ? 'single' : 'other'
      emitter.on('newListener', (event: string, listener: unknown) => { log.push(['new', event, name(listener), emitter.listenerCount(event)]) })
      emitter.on('removeListener', (event: string, listener: unknown) => { log.push(['removed', event, name(listener), emitter.listenerCount(event)]) })
      emitter.on('x', plain)
      emitter.once('y', single)
      emitter.emit('y')
      emitter.off('x', plain)
    })).toEqual([
      ['new', 'removeListener', 'other', 0],
      ['new', 'x', 'plain', 0],
      ['new', 'y', 'single', 0],
      ['removed', 'y', 'single', 0],
      ['removed', 'x', 'plain', 0]
    ])
  })

  // Node hands its own wrapper to `removeListener` here, the one case this emitter is not held to it.
  it('removeListener is given the function the app registered when a once listener runs beside others', () => {
    const emitter = new EventEmitter()
    const single = (): void => {}
    const removed: unknown[] = []
    emitter.on('removeListener', (_event: string, listener: unknown) => { removed.push(listener) })
    emitter.on('x', () => {})
    emitter.once('x', single)
    emitter.emit('x')
    expect(removed).toEqual([single])
  })

  it('removeAllListeners takes one event or every event, and removeAllListeners(undefined) takes neither', () => {
    expect(sameAsNode((emitter, log) => {
      const count = (): number[] => [emitter.listenerCount('x'), emitter.listenerCount('y')]
      emitter.on('x', () => {}).on('x', () => {}).on('y', () => {})
      emitter.removeAllListeners(undefined)
      log.push(count())
      emitter.removeAllListeners('x')
      log.push(count())
      emitter.removeAllListeners()
      log.push(count(), emitter.eventNames())
    })).toEqual([[2, 1], [0, 1], [0, 0], []])
  })

  it('removeAllListeners tells removeListener of each one it takes, last added first', () => {
    expect(sameAsNode((emitter, log) => {
      const a = (): void => {}
      const b = (): void => {}
      emitter.on('removeListener', (event: string, listener: unknown) => { log.push([event, listener === a ? 'a' : listener === b ? 'b' : 'other']) })
      emitter.on('x', a).on('x', b).on('y', a)
      emitter.removeAllListeners()
      log.push(emitter.listenerCount('removeListener'))
    })).toEqual([['x', 'b'], ['x', 'a'], ['y', 'a'], 0])
  })

  it('refuses a listener that is not a function, as Node does', () => {
    const log = sameAsNode((emitter) => { emitter.on('x', undefined as never) })
    expect(log).toEqual([['threw', 'TypeError', 'The "listener" argument must be of type function. Received undefined', 'ERR_INVALID_ARG_TYPE']])
    sameAsNode((emitter) => { emitter.once('x', 'text' as never) })
    sameAsNode((emitter) => { emitter.prependListener('x', null as never) })
    sameAsNode((emitter) => { emitter.off('x', {} as never) })
  })

  it('prependListener and prependOnceListener go first; listeners and eventNames answer copies', () => {
    expect(sameAsNode((emitter, log) => {
      const key = Symbol.for('seams.test')
      const last = (): void => { log.push('last') }
      const first = (): void => { log.push('first') }
      const single = (): void => { log.push('single') }
      emitter.on('x', last).prependListener('x', first).prependOnceListener('x', single)
      emitter.on(key, last)
      log.push(emitter.eventNames(), emitter.listeners('x').map((listener) => listener === single ? 'single' : listener === first ? 'first' : 'last'))
      emitter.listeners('x').length = 0
      emitter.emit('x')
      emitter.emit('x')
      emitter.emit(key)
    })).toEqual([['x', Symbol.for('seams.test')], ['single', 'first', 'last'], 'single', 'first', 'last', 'first', 'last', 'last'])
  })

  it('keeps the listener limit it is given and warns of nothing', () => {
    expect(sameAsNode((emitter, log) => {
      log.push(emitter.getMaxListeners(), emitter.setMaxListeners(0) === emitter, emitter.getMaxListeners())
      emitter.setMaxListeners(-1)
    })).toEqual([10, true, 0, ['threw', 'RangeError', 'The value of "setMaxListeners" is out of range. It must be >= 0. Received -1', 'ERR_OUT_OF_RANGE']])
    sameAsNode((emitter) => { emitter.setMaxListeners('many' as never) })
  })
})

describe('EventEmitter, as the Electron objects here use it', () => {
  it('every registering member answers the object it was called on', () => {
    const emitter = new EventEmitter()
    const fn = (): void => {}
    expect(emitter.on('x', fn)).toBe(emitter)
    expect(emitter.once('x', fn)).toBe(emitter)
    expect(emitter.addListener('x', fn)).toBe(emitter)
    expect(emitter.prependListener('x', fn)).toBe(emitter)
    expect(emitter.prependOnceListener('x', fn)).toBe(emitter)
    expect(emitter.off('x', fn)).toBe(emitter)
    expect(emitter.removeListener('x', fn)).toBe(emitter)
    expect(emitter.removeAllListeners('x')).toBe(emitter)
  })

  it('a subclass is an emitter, and its listeners show in no key of the object', () => {
    class Tray extends EventEmitter {
      readonly title = 'tray'
    }
    const tray = new Tray()
    const seen: unknown[] = []
    tray.on('click', (button: unknown) => { seen.push(button) })
    tray.emit('click', 'left')
    expect(seen).toEqual(['left'])
    expect(Object.keys(tray)).toEqual(['title'])
    expect(JSON.stringify(tray)).toBe('{"title":"tray"}')
  })

  it('works on an object that never ran the constructor', () => {
    const mixed = Object.assign(Object.create(EventEmitter.prototype) as EventEmitter, { name: 'app' })
    const seen: unknown[] = []
    mixed.once('ready', () => { seen.push('ready') })
    expect(mixed.emit('ready')).toBe(true)
    expect(mixed.listenerCount('ready')).toBe(0)
    expect(seen).toEqual(['ready'])
  })

  it('works through the proxy that refuses unknown members: one list of listeners, whichever side registers', () => {
    const target = new EventEmitter()
    const wrapped = refusingProxy(target, (member) => new Error(`no ${member}`), [])
    const seen: unknown[] = []
    expect(wrapped.on('x', () => { seen.push('through the proxy') })).toBe(wrapped)
    target.on('x', () => { seen.push('on the object') })
    expect(wrapped.listenerCount('x')).toBe(2)
    expect(target.emit('x')).toBe(true)
    expect(wrapped.emit('x')).toBe(true)
    expect(seen).toEqual(['through the proxy', 'on the object', 'through the proxy', 'on the object'])
  })
})
