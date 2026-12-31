// process.setUncaughtExceptionCaptureCallback, hasUncaughtExceptionCaptureCallback, _fatalException and _rawDebug, held
// equal to Node 24's by running each case in the page's process and in a Node beside it. A throw is made in a tick, which
// is the callback the page's process runs itself; Node's own timers, rejections and exit are not the page's, so a case that
// would end Node (an error nothing handles) is checked on the page alone, below. The page cannot end itself: what Node does
// then (print the error and exit) is the page's own error handling, here the host's reporter.

import { describe, expect, it, vi } from 'vitest'
import { inNode, inPage, pageProcess } from './support/process-beside-node.js'

const T = "const t = (name, f) => { try { log(name, '=>', f()) } catch (e) { log(name, 'THROWS', e.name, e.code, e.message) } }; "
const THROW_IN_TICK = (message: string): string => `process.nextTick(() => { throw new Error('${message}') })`
const OBSERVE = "process.on('uncaughtExceptionMonitor', (e, o) => log('MONITOR', e.message, o)); process.on('uncaughtException', (e, o) => log('LISTENER', e.message, o)); "

const CASES: Record<string, string> = {
  'nothing is set at the start': 'log(process.hasUncaughtExceptionCaptureCallback())',
  'a callback is taken, and told of': `${T}t('set fn', () => process.setUncaughtExceptionCaptureCallback(() => {})); t('has', () => process.hasUncaughtExceptionCaptureCallback()); t('has(1)', () => process.hasUncaughtExceptionCaptureCallback(1))`,
  'a number is no callback': `${T}t('set 1', () => process.setUncaughtExceptionCaptureCallback(1))`,
  'a string is no callback': `${T}t('set x', () => process.setUncaughtExceptionCaptureCallback('x'))`,
  'an object is no callback': `${T}t('set {}', () => process.setUncaughtExceptionCaptureCallback({}))`,
  'undefined is no callback': `${T}t('set undefined', () => process.setUncaughtExceptionCaptureCallback()); t('set undefined', () => process.setUncaughtExceptionCaptureCallback(undefined))`,
  'a class is a function': `${T}t('class', () => process.setUncaughtExceptionCaptureCallback(class A {})); t('has', () => process.hasUncaughtExceptionCaptureCallback())`,
  'null with nothing set is accepted': `${T}t('null', () => process.setUncaughtExceptionCaptureCallback(null)); t('has', () => process.hasUncaughtExceptionCaptureCallback())`,
  'a second callback is refused, and the first stays': `${T}process.setUncaughtExceptionCaptureCallback(() => log('first')); t('twice', () => process.setUncaughtExceptionCaptureCallback(() => log('second'))); process.nextTick(() => {}); t('fatal', () => process._fatalException(new Error('x')))`,
  'null clears it, and a new one may follow': `${T}process.setUncaughtExceptionCaptureCallback(() => {}); t('clear', () => process.setUncaughtExceptionCaptureCallback(null)); t('has', () => process.hasUncaughtExceptionCaptureCallback()); t('again', () => process.setUncaughtExceptionCaptureCallback(null)); t('set', () => process.setUncaughtExceptionCaptureCallback(() => {})); t('has', () => process.hasUncaughtExceptionCaptureCallback())`,
  'what the two setters answer': "const first = process.setUncaughtExceptionCaptureCallback(() => {}); const cleared = process.setUncaughtExceptionCaptureCallback(null); log(first, cleared)",
  'the lengths': 'log(process.setUncaughtExceptionCaptureCallback.length, process.hasUncaughtExceptionCaptureCallback.length, process._fatalException.length, process._rawDebug.length)',
  'a throw in a tick reaches the capture callback with the error alone, after the monitor, and no listener hears it': `${OBSERVE}process.setUncaughtExceptionCaptureCallback((...args) => log('CAPTURE', args[0].message, args.length)); ${THROW_IN_TICK('from tick')}`,
  'a throw in a tick after the callback is cleared reaches the listeners': `${OBSERVE}process.setUncaughtExceptionCaptureCallback((e) => log('CAPTURE', e.message)); process.setUncaughtExceptionCaptureCallback(null); ${THROW_IN_TICK('after clear')}`,
  'a throw in a tick, no capture callback, reaches the monitor and the listener': `${OBSERVE}${THROW_IN_TICK('plain')}`,
  'two throws, each to the callback': `process.setUncaughtExceptionCaptureCallback((e) => log('CAPTURE', e.message)); ${THROW_IN_TICK('one')}; ${THROW_IN_TICK('two')}`,
  'the callback runs on and the program with it': "process.setUncaughtExceptionCaptureCallback((e) => log('CAPTURE', e.message)); process.nextTick(() => { throw new Error('first') }); process.nextTick(() => log('next tick ran')); setTimeout(() => log('later ran'), 200)",
  'a thrown value that is no Error': "process.setUncaughtExceptionCaptureCallback((e) => log('CAPTURE', typeof e, e)); process.nextTick(() => { throw 42 })",
  '_fatalException with a listener': "process.on('uncaughtException', (e, o) => log('LISTENER', e.message, o)); log(process._fatalException(new Error('x'), false)); log(process._fatalException(new Error('y'), true))",
  '_fatalException with a capture callback': "process.setUncaughtExceptionCaptureCallback((e, ...rest) => log('CAPTURE', e.message, rest.length)); log(process._fatalException(new Error('x')))",
  '_fatalException with both takes the callback alone': "process.on('uncaughtException', (e, o) => log('LISTENER', e.message, o)); process.setUncaughtExceptionCaptureCallback((e) => log('CAPTURE', e.message)); log(process._fatalException(new Error('x')))",
  '_fatalException with a value that is no Error': "process.on('uncaughtException', (e, o) => log('LISTENER', typeof e, e, o)); log(process._fatalException(42))",
  '_fatalException tells the monitor, with the origin': "process.on('uncaughtExceptionMonitor', (e, o) => log('MONITOR', e.message, o)); process.on('uncaughtException', (e, o) => log('LISTENER', e.message, o)); log(process._fatalException(new Error('x'), true))",
  '_fatalException with a capture callback tells the monitor first': "process.on('uncaughtExceptionMonitor', (e, o) => log('MONITOR', e.message, o)); process.setUncaughtExceptionCaptureCallback((e) => log('CAPTURE', e.message)); log(process._fatalException(new Error('x'), false))",
  'a second listener hears too, and a once-listener once': "process.on('uncaughtException', (e) => log('A', e.message)); process.once('uncaughtException', (e) => log('B', e.message)); process._fatalException(new Error('1')); process._fatalException(new Error('2'))"
}

// A case with a timer of its own waits past it. It is far past the ticks left after a throw, which Node runs only once its loop
// has turned: a timer of a few milliseconds would be due first on a slow computer, and Node's own order would change.
const SETTLES: Readonly<Record<string, number>> = { 'the callback runs on and the program with it': 500 }

describe('the uncaught-exception capture callback and _fatalException, beside Node 24', () => {
  it.each(Object.entries(CASES))('%s', async (name, body) => {
    const node = inNode(body, [], SETTLES[name])
    const page = await inPage(body, {}, SETTLES[name])
    expect(page).toEqual(node)
  })
})

describe('what a page does where Node would end', () => {
  it('_fatalException answers false when nothing takes the error, as Node does before it exits', () => {
    const { process } = pageProcess()
    expect(process._fatalException(new Error('x'))).toBe(false)
  })

  it('an error in a tick that nothing takes goes to the host\'s reporter, as it did, and a capture callback keeps it from there', async () => {
    const { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR } = await import('../globals.js')
    const reported: unknown[] = []
    const target: Parameters<typeof installGlobals>[1] = {}
    installGlobals({ reportError: (error, origin) => { reported.push([(error as Error).message, origin]) }, root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
    const { process } = { process: target.process! }
    process.nextTick(() => { throw new Error('nobody took it') })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(reported).toEqual([['nobody took it', 'nextTick']])
    const caught: string[] = []
    process.setUncaughtExceptionCaptureCallback((error) => { caught.push((error as Error).message) })
    process.nextTick(() => { throw new Error('taken') })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(caught).toEqual(['taken'])
    expect(reported).toHaveLength(1)
  })

  it('a capture callback that throws is reported to the host, where Node would exit with code 7', async () => {
    const { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR } = await import('../globals.js')
    const reported: unknown[] = []
    const target: Parameters<typeof installGlobals>[1] = {}
    installGlobals({ reportError: (error) => { reported.push((error as Error).message) }, root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
    const process = target.process!
    process.setUncaughtExceptionCaptureCallback(() => { throw new Error('capture threw') })
    process.nextTick(() => { throw new Error('first') })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(reported).toEqual(['capture threw'])
  })
})

describe('process._rawDebug without the page\'s util', () => {
  const CASES_PLAIN: Record<string, string> = {
    'strings': "process._rawDebug('a', 'b')",
    'a string and a number': "process._rawDebug('count', 3)",
    'no arguments': 'process._rawDebug()',
    'two lines in one string': "process._rawDebug('multi\\nline', 'two')",
    'what it returns': "log(process._rawDebug('r'))",
    'nothing goes through stderr.write': "process.stderr.write = () => log('through stderr.write'); process._rawDebug('direct')"
  }
  it.each(Object.entries(CASES_PLAIN))('%s, beside Node', async (_name, body) => {
    const node = inNode(body)
    const page = await inPage(body)
    expect(page).toEqual(node)
  })
})

describe('process._rawDebug with the page\'s util', () => {
  it('formats its arguments as util.format does, which is what Node does', async () => {
    const { format } = await import('../polyfills/util.js')
    const { process } = pageProcess()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      process._rawDebug('%s:%d', 'q', 5)
      process._rawDebug('a', 1, { x: 1 }, '%s', 'z')
      process._rawDebug('100%', 5)
      process._rawDebug()
      expect(error.mock.calls).toEqual([[format('%s:%d', 'q', 5)], [format('a', 1, { x: 1 }, '%s', 'z')], [format('100%', 5)], [format()]])
      expect(error.mock.calls[0]).toEqual(['q:5'])
    } finally {
      error.mockRestore()
    }
  })

  const CASES_FORMATTED: Record<string, string> = {
    'a format with %s and %d': "process._rawDebug('%s:%d', 'q', 5)",
    'one %s': "process._rawDebug('%s', 'only')",
    'a percent sign and a number': "process._rawDebug('100%', 5)",
    'strings, numbers and a trailing format': "process._rawDebug('a', 1, '%s', 'z')",
    'undefined and null': 'process._rawDebug(undefined, null)'
  }
  it.each(Object.entries(CASES_FORMATTED))('%s, beside Node', async (_name, body) => {
    await import('../polyfills/util.js')
    const node = inNode(body)
    const page = await inPage(body)
    expect(page).toEqual(node)
  })
})
