// `process.kill`, `process._kill`, `process.ref` and `process.unref` on the page's `process`. Every case runs the same
// lines in a Node 24 child and against the shim, so a message, a code or a number is held to what Node answers; what the
// page cannot do (end its own program, stop itself) is held to what the shim says it does instead.

import { spawnSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type ShimProcess } from '../globals.js'

function install (): ShimProcess {
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  return target.process as ShimProcess
}

/** Runs `body` (a function body over `process`, returning JSON-able data) in a Node child; what it printed, parsed. */
function inNode (body: string): { result: unknown, signal: string | null, status: number | null, stdout: string } {
  const run = spawnSync(process.execPath, ['-e', `Promise.resolve((async () => {${body}})()).then((value) => console.log(JSON.stringify(value)))`], { encoding: 'utf8', timeout: 20_000 })
  let result: unknown
  try { result = JSON.parse(run.stdout.trim().split('\n').pop() ?? 'null') } catch { result = undefined }
  return { result, signal: run.signal, status: run.status, stdout: run.stdout }
}

/** Runs the same `body` against the shim's `process`. */
async function inShim (body: string, shim: ShimProcess): Promise<unknown> {
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (name: string, body: string) => (process: ShimProcess) => Promise<unknown>
  return JSON.parse(JSON.stringify(await new AsyncFunction('process', body)(shim)) ?? 'null')
}

// A pid no process has, and the page's own, which Node's child writes as `process.pid`.
const NONE = 99999999

describe('process.kill and process._kill', () => {
  it('answer a wrong pid, a wrong signal and a pid nothing has as Node does', async () => {
    const body = `
      const out = []
      const tries = [
        ['no argument', () => process.kill()],
        ['text pid', () => process.kill('abc')],
        ['float pid', () => process.kill(1.5)],
        ['null pid', () => process.kill(null)],
        ['pid too large', () => process.kill(2 ** 32 + ${NONE}, 0)],
        ['nothing, signal 0', () => process.kill(${NONE}, 0)],
        ['nothing, default signal', () => process.kill(${NONE})],
        ['nothing as text', () => process.kill('${NONE}', 0)],
        ['unknown name', () => process.kill(${NONE}, 'SIGFOO')],
        ['lower case name', () => process.kill(${NONE}, 'sigterm')],
        ['signal 999, nothing', () => process.kill(${NONE}, 999)],
        ['signal -1, nothing', () => process.kill(${NONE}, -1)],
        ['signal 64, nothing', () => process.kill(${NONE}, 64)],
        ['group nothing', () => process.kill(-${NONE}, 0)],
        ['float signal', () => process.kill(${NONE}, 1.5)],
        ['text number signal', () => process.kill(${NONE}, '9')],
        ['null signal', () => process.kill(${NONE}, null)],
        ['empty signal', () => process.kill(${NONE}, '')],
        ['symbol signal', () => process.kill(${NONE}, Symbol('x'))],
        ['_kill nothing', () => process._kill(${NONE}, 0)],
        ['_kill nothing, 999', () => process._kill(${NONE}, 999)],
        ['_kill group nothing', () => process._kill(-${NONE}, 15)],
        ['own, signal 0', () => process.kill(process.pid, 0)],
        ['own, 999', () => process.kill(process.pid, 999)],
        ['own, -1', () => process.kill(process.pid, -1)],
        ['own, 65', () => process.kill(process.pid, 65)],
        ['_kill own, 0', () => process._kill(process.pid, 0)],
        ['_kill own, 999', () => process._kill(process.pid, 999)],
        ['own group, signal 0', () => process.kill(0, 0)],
        ['kill returns', () => process.kill(process.pid, '0') ]
      ]
      for (const [name, run] of tries) {
        try { out.push([name, 'returned', run()]) } catch (error) { out.push([name, error.name, error.code, error.errno, error.syscall, error.message]) }
      }
      return out`
    const node = inNode(body)
    expect(node.result, node.stdout).toBeInstanceOf(Array)
    const shim = install()
    // The page is pid 1: its own pid in the script text is the page's.
    const here = await inShim(body, shim)
    expect(here).toEqual(node.result)
  })

  it('send a signal a listener holds to that listener later, with its name and number, and report success at once', async () => {
    const process = install()
    const heard: unknown[] = []
    process.on('SIGUSR2', (...args: unknown[]) => { heard.push(args) })
    expect(process.kill(process.pid, 'SIGUSR2')).toBe(true)
    expect(heard).toEqual([])
    await vi.waitFor(() => { expect(heard).toEqual([['SIGUSR2', 12]]) })
    process.kill(process.pid, 12)
    await vi.waitFor(() => { expect(heard).toHaveLength(2) })
    // Pid 0 is the page's own group.
    process.kill(0, 'SIGUSR2')
    await vi.waitFor(() => { expect(heard).toHaveLength(3) })
    const node = inNode(`
      const heard = []
      process.on('SIGUSR2', (...args) => { heard.push(args) })
      const returned = process.kill(process.pid, 'SIGUSR2')
      const before = heard.length
      await new Promise((resolve) => setTimeout(resolve, 100))
      return [returned, before, heard]`)
    expect(node.result).toEqual([true, 0, [['SIGUSR2', 12]]])
  })

  it('does nothing for the signals a program ignores unless told otherwise, in Node and here', () => {
    const names = ['SIGCHLD', 'SIGCONT', 'SIGURG', 'SIGWINCH', 'SIGPIPE', 'SIGXFSZ']
    const node = inNode(`
      const out = []
      process.on('exit', () => out.push('exit'))
      for (const name of ${JSON.stringify(names)}) out.push(process.kill(process.pid, name))
      await new Promise((resolve) => setTimeout(resolve, 50))
      return out`)
    expect(node.result).toEqual([true, true, true, true, true, true])
    const process = install()
    const ended = vi.fn()
    ;(process.reallyExit as unknown as Record<symbol, { end?: (code: number | null, signal: string | null) => never }>)[Symbol.for('orivon.process.host')]!.end = ended as never
    for (const name of [...names, 'SIGUSR1', 'SIGSTOP', 'SIGTSTP', 'SIGTTIN', 'SIGTTOU']) expect(process.kill(process.pid, name), name).toBe(true)
    expect(ended).not.toHaveBeenCalled()
  })

  it('ends the program for every other signal, with no \'exit\' event, as it ends Node, the signal as the reason', () => {
    const names = ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGUSR2', 'SIGALRM']
    for (const name of names) {
      const node = inNode(`process.on('exit', () => console.log('exit event')); process.kill(process.pid, '${name}'); await new Promise((resolve) => setTimeout(resolve, 1000)); return 'survived'`)
      expect([name, node.signal, node.stdout], name).toEqual([name, name, ''])
    }
    for (const name of names) {
      const process = install()
      const onExit = vi.fn()
      process.on('exit', onExit)
      class Stop extends Error {}
      const ended: unknown[] = []
      ;(process.reallyExit as unknown as Record<symbol, { end?: (code: number | null, signal: string | null) => never }>)[Symbol.for('orivon.process.host')]!.end = (code, signal) => { ended.push([code, signal]); throw new Stop() }
      expect(() => process.kill(process.pid, name), name).toThrow(Stop)
      expect(ended).toEqual([[null, name]])
      expect(onExit).not.toHaveBeenCalled()
    }
    // With no host to end it, the page throws the refusal naming the signal.
    expect(() => install().kill(1, 'SIGTERM')).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'process.kill', reason: 'not-applicable' }))
  })

  it('never lets a listener hold SIGKILL or SIGSTOP: they end the program (or pass) whatever listens', () => {
    const process = install()
    expect(() => process.on('SIGKILL', () => {})).toThrow(expect.objectContaining({ code: 'EINVAL', syscall: 'uv_signal_start' }))
    expect(() => process.kill(process.pid, 'SIGKILL')).toThrow(expect.objectContaining({ api: 'process.kill' }))
  })

  it('refuses a pid no child_process child holds with ESRCH, and asks a child through the pid registry for the rest', async () => {
    const process = install()
    expect(() => process.kill(2)).toThrow(expect.objectContaining({ code: 'ESRCH', errno: -3, syscall: 'kill', message: 'kill ESRCH' }))
    const calls: unknown[] = []
    const slot = Symbol.for('orivon.process.pids')
    const holder = globalThis as unknown as Record<symbol, unknown>
    const before = holder[slot]
    holder[slot] = { signalChild: (pid: number, signal: string | 0): boolean | undefined => { calls.push([pid, signal]); return pid === 7 ? true : undefined } }
    try {
      expect(process.kill(7, 0)).toBe(true)
      expect(process.kill(7, 'SIGTERM')).toBe(true)
      expect(process.kill(7, 15)).toBe(true)
      // A pid the registry has not is ESRCH whatever the signal; a signal that does not exist is EINVAL for one it has.
      expect(() => process.kill(8, 999)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
      expect(() => process.kill(7, 999)).toThrow(expect.objectContaining({ code: 'EINVAL', errno: -22, message: 'kill EINVAL' }))
      expect(process._kill(7, 0)).toBe(0)
      expect(process._kill(8, 0)).toBe(-3)
      expect(process._kill(7, 999)).toBe(-22)
      // Signal 0 only asks whether the child runs; any other first asks that, then sends.
      expect(calls).toEqual([[7, 0], [7, 0], [7, 'SIGTERM'], [7, 0], [7, 'SIGTERM'], [8, 0], [7, 0], [7, 0], [8, 0], [7, 0]])
    } finally {
      holder[slot] = before
    }
  })
})

describe('process.ref and process.unref', () => {
  it('call the method an object marks itself with, else its own ref or unref, and nothing else, returning nothing', async () => {
    const body = `
      const calls = []
      const refable = { [Symbol.for('nodejs.ref')] () { calls.push(['ref', this === refable, arguments.length]) }, [Symbol.for('nodejs.unref')] () { calls.push(['unref', this === refable, arguments.length]) } }
      const onlyRef = { [Symbol.for('nodejs.ref')] () { calls.push(['onlyRef']) } }
      const plain = { ref () { calls.push(['plain ref', this === plain]) }, unref () { calls.push(['plain unref']) } }
      const marked = { [Symbol.for('nodejs.ref')] () { calls.push(['marked']) }, ref () { calls.push(['plain, never called']) } }
      const notAFunction = { ref: 5, [Symbol.for('nodejs.unref')]: 'x' }
      const returned = [process.ref(refable), process.unref(refable), process.ref(), process.unref(), process.ref(5), process.unref('x'), process.ref({}), process.unref(null), process.unref(onlyRef), process.ref(onlyRef), process.ref(plain), process.unref(plain), process.ref(marked), process.ref(notAFunction), process.unref(notAFunction)]
      return [calls, returned.map((value) => String(value))]`
    const node = inNode(body)
    expect(node.result, node.stdout).toBeInstanceOf(Array)
    expect(await inShim(body, install())).toEqual(node.result)
  })
})
