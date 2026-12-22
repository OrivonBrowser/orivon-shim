// What the page's own error handling and a closing tab tell the program's process. The page is a target with its own
// listeners, dispatched to as a browser does; what Node does with the same errors is held beside it where Node has them.

import { spawnSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../globals.js'

function page () {
  const listeners = new Map<string, Set<Function>>()
  const reportError = vi.fn((error: unknown) => { dispatch('error', { error, message: 'Uncaught' }) })
  const target: GlobalsTarget = {
    reportError,
    addEventListener: (type, listener) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(listener) },
    removeEventListener: (type, listener) => { listeners.get(type)?.delete(listener) }
  }
  const dispatch = (type: string, fields: object): { prevented: boolean } => {
    const state = { prevented: false }
    for (const listener of listeners.get(type) ?? []) listener({ ...fields, preventDefault: () => { state.prevented = true } } as never)
    return state
  }
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  const listening = (): string[] => [...listeners].filter(([, set]) => set.size > 0).map(([type]) => type).sort()
  return { process: target.process!, dispatch, listening, reportError }
}

/** What Node hands its listeners for a rejection of `reason` nobody handles. */
function inNode (reason: string): unknown {
  const script = `process.on('uncaughtException', (e, o) => console.log(JSON.stringify([e.name, e.code, e.message, o]))); Promise.reject(${reason})`
  return JSON.parse(spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' }).stdout)
}

describe('the page\'s errors, as the process\'s', () => {
  it('listens only while the program does', () => {
    const { process, listening } = page()
    expect(listening()).toEqual([])
    const listener = (): void => {}
    process.on('uncaughtException', listener)
    expect(listening()).toEqual(['error', 'rejectionhandled', 'unhandledrejection'])
    process.removeListener('uncaughtException', listener)
    expect(listening()).toEqual([])
    process.once('unhandledRejection', listener)
    process.removeAllListeners()
    expect(listening()).toEqual([])
    process.setUncaughtExceptionCaptureCallback(listener)
    expect(listening()).toContain('error')
    process.setUncaughtExceptionCaptureCallback(null)
    expect(listening()).toEqual([])
  })

  it('hands a throw of a timer or a DOM listener to uncaughtException, and keeps the page from printing it', () => {
    const { process, dispatch } = page()
    const seen: unknown[] = []
    process.on('uncaughtException', (error: unknown, origin: unknown) => { seen.push(error, origin) })
    const boom = new Error('boom')
    expect(dispatch('error', { error: boom, message: 'Uncaught Error: boom' }).prevented).toBe(true)
    expect(seen).toEqual([boom, 'uncaughtException'])
    expect(dispatch('error', { error: null, message: 'Script error.' }).prevented).toBe(false)
    expect(dispatch('error', {}).prevented).toBe(false)
    expect(seen).toHaveLength(2)
  })

  // What Chromium 151 puts in the window's 'error' event for each.
  it.each([
    'ResizeObserver loop completed with undelivered notifications.',
    'Uncaught Error: thrown in a page Worker'
  ])('keeps an event that carries no thrown value from the listeners: %s', (message) => {
    const { process, dispatch } = page()
    const seen: unknown[] = []
    process.on('uncaughtException', (error: unknown) => { seen.push(error) })
    expect(dispatch('error', { error: null, message }).prevented).toBe(false)
    expect(seen).toEqual([])
    process.setUncaughtExceptionCaptureCallback((error) => { seen.push(error) })
    expect(dispatch('error', { error: null, message }).prevented).toBe(false)
    expect(seen).toEqual([])
    process.setUncaughtExceptionCaptureCallback(null)
  })

  it('hands a thrown null to uncaughtException, as Node does', () => {
    const { process, dispatch } = page()
    const seen: unknown[] = []
    process.on('uncaughtException', (error: unknown) => { seen.push(error) })
    expect(dispatch('error', { error: null, message: 'Uncaught null' }).prevented).toBe(true)
    expect(seen).toEqual([null])
  })

  it('hands a rejection to unhandledRejection, and its later handling to rejectionHandled', () => {
    const { process, dispatch } = page()
    const seen: unknown[] = []
    process.on('uncaughtException', () => { seen.push('uncaught') })
    process.on('unhandledRejection', (reason: unknown, promise: unknown) => { seen.push(reason, promise) })
    process.on('rejectionHandled', (promise: unknown) => { seen.push(promise) })
    const promise = {}
    expect(dispatch('unhandledrejection', { reason: 'why', promise }).prevented).toBe(true)
    dispatch('rejectionhandled', { promise })
    expect(seen).toEqual(['why', promise, promise])
  })

  it.each(['5', "'why'", '({ a: 1 })'])('with no unhandledRejection listener, a rejection of %s is the uncaught exception Node makes of it', (reason) => {
    const { process, dispatch } = page()
    let seen: unknown
    process.on('uncaughtException', (e: Error & { code?: string }, origin: unknown) => { seen = [e.name, e.code, e.message, origin] })
    dispatch('unhandledrejection', { reason: new Function(`return ${reason}`)(), promise: {} })
    expect(seen).toEqual(inNode(reason))
  })

  it('leaves what nothing takes to the page, and tells the monitor of an error the shim reports once', async () => {
    const { process, dispatch, reportError } = page()
    const monitor = vi.fn()
    process.on('uncaughtExceptionMonitor', monitor)
    expect(dispatch('error', { error: new Error('a'), message: 'a' }).prevented).toBe(false)
    expect(monitor).toHaveBeenCalledTimes(1)
    process.nextTick(() => { throw new Error('b') })
    await new Promise<void>((resolve) => { process.nextTick(resolve) })
    expect(reportError).toHaveBeenCalledTimes(1)
    expect(monitor).toHaveBeenCalledTimes(2)
  })
})

describe('a tab that closes, as a terminal that does', () => {
  it('sends SIGHUP, and \'exit\' when a listener calls process.exit', () => {
    const { process, dispatch, listening } = page()
    const seen: unknown[] = []
    process.on('exit', (code: unknown) => { seen.push('exit', code) })
    expect(listening()).toEqual([])
    process.on('SIGHUP', (signal: unknown, number: unknown) => { seen.push(signal, number); process.exit(3) })
    dispatch('pagehide', { persisted: true })
    expect(seen).toEqual([])
    dispatch('pagehide', { persisted: false })
    expect(seen).toEqual(['SIGHUP', 1, 'exit', 3])
  })
})

describe('what a program reads of itself without looking', () => {
  it('has the login variables, the user os.userInfo() names among them', async () => {
    const { userInfo } = await import('../polyfills/os.js')
    const { process } = page()
    expect((process.env.PATH as string).split(':')).toContain('/usr/bin')
    expect([process.env.USER, process.env.LOGNAME, process.env.SHELL]).toEqual([userInfo().username, userInfo().username, userInfo().shell])
    expect([process.env.PWD, process.env.LANG]).toEqual([VIRTUAL_ROOT, 'C.UTF-8'])
  })

  it('has a pid of its own in each tab, which it can signal, and pid 1 belongs to somebody else as in Node', () => {
    const pids = new Set(Array.from({ length: 20 }, () => page().process.pid))
    expect(pids.size).toBeGreaterThan(18)
    const { process } = page()
    expect(process.pid).toBeGreaterThanOrEqual(1000)
    expect(process.ppid).toBe(1)
    expect(process.kill(process.pid, 0)).toBe(true)
    const node = spawnSync(globalThis.process.execPath, ['-e', "try { process.kill(1, 0) } catch (e) { process.stdout.write(e.code) }"], { encoding: 'utf8' })
    expect(() => process.kill(1, 0)).toThrow(expect.objectContaining({ code: 'EPERM' }))
    if (globalThis.process.platform === 'linux' && globalThis.process.getuid?.() !== 0) expect(node.stdout).toBe('EPERM')
  })
})
