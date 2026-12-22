// `process.kill`, `process._kill`, `process.ref` and `process.unref` on the page's `process`. Every case runs the same
// lines in a Node 24 child and against the shim, so a message, a code or a number is held to what Node answers; what the
// page cannot do (end its own program, stop itself) is held to what the shim says it does instead.

import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type ShimProcess } from '../globals.js'
import { asLinuxErrno, HOST_IS_LINUX, linuxErrno } from './support/linux-errno.js'
import { asLinuxReturnedErrno, asLinuxSignal } from './support/linux-os.js'

function install (): ShimProcess {
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  return target.process as ShimProcess
}

/** The cases, in plain JavaScript so both runtimes run the same text: the shim's side calls them here, Node's in a child. */
const CASES = createRequire(import.meta.url)('./process-cases.cjs') as Record<string, (process: unknown, ...args: unknown[]) => unknown>
const NODE_RUNNER = fileURLToPath(new URL('./process-cases-node.cjs', import.meta.url))

/** Runs the named case in a Node child; what it printed, parsed. */
function inNode (name: string, ...args: unknown[]): { result: unknown, signal: string | null, status: number | null, stdout: string } {
  const run = spawnSync(process.execPath, [NODE_RUNNER, name, JSON.stringify(args)], { encoding: 'utf8', timeout: 20_000 })
  let result: unknown
  try { result = JSON.parse(run.stdout.trim().split('\n').pop() ?? 'null') } catch { result = undefined }
  return { result, signal: run.signal, status: run.status, stdout: run.stdout }
}

/** Runs the same case against the shim's `process`. */
async function inShim (name: string, shim: ShimProcess, ...args: unknown[]): Promise<unknown> {
  const run = CASES[name]
  if (run === undefined) throw new Error(`no case named ${name}`)
  return JSON.parse(JSON.stringify(await run(shim, ...args)) ?? 'null')
}

/**
 * What Node answers to `kill-wrong-arguments`, as Node on Linux answers it. The number of an errno is the system's (Windows
 * numbers ESRCH -4040 and EINVAL -4071), so on another host it is the number Node on Linux gives that code. Linux looks for
 * the pid before it checks the signal, so a signal that does not exist is ESRCH for a pid nothing has; macOS checks the signal
 * first and answers EINVAL. The four answers below are what Linux gives, which the shim must give on every host: on a Linux
 * host the test holds them to Node's own, live.
 */
const PID_BEFORE_SIGNAL = new Map<string, unknown[]>(['signal 999, nothing', 'signal -1, nothing', 'signal 64, nothing'].map((name) =>
  [name, [name, 'Error', 'ESRCH', linuxErrno('ESRCH'), 'kill', 'kill ESRCH']]))
PID_BEFORE_SIGNAL.set('_kill nothing, 999', ['_kill nothing, 999', 'returned', linuxErrno('ESRCH')])

function asLinuxAnswers (result: unknown[]): unknown[] {
  return result.map((entry) => {
    // A return is [name, 'returned', value]; a throw is [name, error name, code, errno, syscall, message].
    const [name, kind, code, errno, ...rest] = entry as unknown[]
    const linux = PID_BEFORE_SIGNAL.get(name as string)
    if (linux !== undefined) return linux
    return kind === 'returned' ? [name, kind, asLinuxReturnedErrno(code)] : [name, kind, code, asLinuxErrno(code, errno), ...rest]
  })
}

describe('process.kill and process._kill', () => {
  it('answer a wrong pid, a wrong signal and a pid nothing has as Node does', async () => {
    const node = inNode('kill-wrong-arguments')
    expect(node.result, node.stdout).toBeInstanceOf(Array)
    const expected = asLinuxAnswers(node.result as unknown[])
    // The case's own pid is the page's.
    const here = await inShim('kill-wrong-arguments', install())
    expect(here).toEqual(expected)
    // On a Linux host the answers above are Node's own, unchanged.
    if (HOST_IS_LINUX) expect(expected).toEqual(node.result)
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
  })

  // Node on Windows has no SIGUSR2 to send (it refuses the name), so there is nothing to observe there.
  it.skipIf(process.platform === 'win32')('send Node a signal a listener holds to that listener later, with its name and its number on Linux, and report success at once', () => {
    const node = inNode('kill-reaches-a-listener')
    const [returned, before, heard] = node.result as [unknown, unknown, Array<[string, number]>]
    // The number is the system's: Node on macOS numbers SIGUSR2 31, Node on Linux 12.
    expect([returned, before, heard.map(([name, number]) => [name, asLinuxSignal(number)])]).toEqual([true, 0, [['SIGUSR2', 12]]])
  })

  const IGNORED = ['SIGCHLD', 'SIGCONT', 'SIGURG', 'SIGWINCH', 'SIGPIPE', 'SIGXFSZ']

  // Node on Windows has no SIGCHLD, SIGCONT, SIGURG, SIGPIPE or SIGXFSZ to send (it refuses the names).
  it.skipIf(process.platform === 'win32')('does nothing for the signals Node ignores unless told otherwise', () => {
    const node = inNode('kill-ignored-signals', IGNORED)
    expect(node.result).toEqual([true, true, true, true, true, true])
  })

  it('does nothing for the signals a program ignores unless told otherwise, here', () => {
    const process = install()
    const ended = vi.fn()
    ;(process.reallyExit as unknown as Record<symbol, { end?: (code: number | null, signal: string | null) => never }>)[Symbol.for('orivon.process.host')]!.end = ended as never
    for (const name of [...IGNORED, 'SIGUSR1', 'SIGSTOP', 'SIGTSTP', 'SIGTTIN', 'SIGTTOU']) expect(process.kill(process.pid, name), name).toBe(true)
    expect(ended).not.toHaveBeenCalled()
  })

  const ENDING = ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGUSR2', 'SIGALRM']

  // Node on Windows ends a program that kills itself by an exit status, with no signal as the reason, and has no SIGUSR2 or SIGALRM.
  it.skipIf(process.platform === 'win32')('ends Node for every other signal, with no \'exit\' event, the signal as the reason', () => {
    for (const name of ENDING) {
      const node = inNode('kill-ends-the-program', name)
      expect([name, node.signal, node.stdout], name).toEqual([name, name, ''])
    }
  })

  it('ends the program for every other signal, with no \'exit\' event, the signal as the reason', () => {
    for (const name of ENDING) {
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
    const alone = install()
    expect(() => alone.kill(alone.pid, 'SIGTERM')).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'process.kill', reason: 'not-applicable' }))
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
    const node = inNode('ref-and-unref')
    expect(node.result, node.stdout).toBeInstanceOf(Array)
    expect(await inShim('ref-and-unref', install())).toEqual(node.result)
  })
})
