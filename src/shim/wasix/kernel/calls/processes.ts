// Processes: starting a program, replacing one with another, waiting for a child.

import { PathError } from '../../../wasi/fds.js'
import { unsigned } from '../../../wasi/memory.js'
import { Budget, environment, execLines, listLines, merged, pathText, stringArray, text, withinArgumentLimit } from '../programs/arguments.js'
import { live } from '../call.js'
import { E } from '../errno.js'
import { applyActions, type FileAction, fileActions, ignoredSignals } from '../programs/spawn.js'
import { DEFAULT_PATH } from '../programs/index.js'
import type { Call, CallFamily, Process } from '../types.js'
import { NEVER } from '../types.js'
import { startStdio } from '../programs/stdio.js'

interface Start {
  readonly name: string
  readonly args: readonly string[]
  /** Undefined keeps the caller's environment. */
  readonly env: readonly string[] | undefined
  /** Set to search a bare name in these folders. */
  readonly searchPath: string | undefined
}

/**
 * `proc_exec*`: the calling process runs another program, and the call does not answer unless that fails. In a vfork the
 * process is the child that has no thread yet: it starts here, the caller's thread is the parent again and hears 0.
 */
async function replace (call: Call, start: Start): Promise<number | typeof NEVER> {
  const { kernel, process, thread } = call
  const { name, searchPath } = start
  const env = start.env ?? process.env
  const args = start.args.length === 0 ? [name] : start.args
  withinArgumentLimit(args, env)
  const loaded = await kernel.loadProgram(name, { cwd: process.cwd, searchPath, args, wanted: () => { live(call) } })
  // Of two threads that exec, the one whose program is ready first stops the other here.
  live(call)
  await kernel.replaceProgram(process, loaded.program, loaded.args, env)
  if (thread.borrowed === undefined) return NEVER
  thread.borrowed = undefined
  return 0
}

/** The older two calls have no way to answer: a failure ends the program with the errno. */
async function replaceOrEnd (call: Call, start: () => Start): Promise<number | typeof NEVER> {
  try {
    return await replace(call, start())
  } catch (error) {
    if (!(error instanceof PathError)) throw error
    live(call)
    call.kernel.endProcess(call.process, { code: error.errno })
    if (call.thread.borrowed === undefined) return NEVER
    call.thread.borrowed = undefined
    return 0
  }
}

function exec2 (call: Call, namePtr: number, nameLength: number, argsPtr: number, argsLength: number, envPtr: number, envLength: number): () => Start {
  return () => {
    const { memory, process } = call
    const changes = unsigned(envPtr) === 0 ? [] : environment(listLines(text(memory, envPtr, envLength)))
    return {
      name: pathText(memory, namePtr, nameLength),
      args: execLines(text(memory, argsPtr, argsLength)),
      env: merged(process.env, changes),
      searchPath: undefined
    }
  }
}

function searchFrom (call: Call, searchPath: number, pathPtr: number, pathLength: number): string | undefined {
  if (searchPath === 0) return undefined
  return unsigned(pathPtr) === 0 ? DEFAULT_PATH : text(call.memory, pathPtr, pathLength)
}

interface Spawn extends Start {
  readonly actions: readonly FileAction[]
  readonly ignored: ReadonlySet<number>
}

/** `posix_spawn`: a child of the caller running the program, its number written to `resultPtr`. */
async function spawn (call: Call, start: Spawn, resultPtr: number): Promise<number> {
  const { kernel, process } = call
  const fds = call.fds.copy()
  try {
    const cwd = await applyActions(call, start.actions, fds, process.cwd)
    const args = start.args
    const env = start.env ?? process.env
    withinArgumentLimit(args, env)
    const loaded = await kernel.loadProgram(start.name, { cwd, searchPath: start.searchPath, args, wanted: () => { live(call) } })
    await fds.closeForExec()
    live(call)
    const child = kernel.startProcess({
      program: loaded.program,
      args: loaded.args,
      env,
      cwd,
      fds,
      parent: process,
      ignoredSignals: start.ignored
    })
    call.memory.u32(resultPtr, child.pid)
    return 0
  } catch (error) {
    await fds.closeAll()
    throw error
  }
}

/** `proc_spawn2` and `proc_spawn3` differ only in how the arguments and the environment are written. */
async function spawnFrom (
  call: Call, read: () => Pick<Spawn, 'args' | 'env'>, namePtr: number, nameLength: number, actionsPtr: number,
  actions: number, signalsPtr: number, signals: number, searchPath: number, pathPtr: number, pathLength: number, resultPtr: number
): Promise<number> {
  const { memory, process } = call
  memory.bytes(resultPtr, 4)
  const { args, env } = read()
  return await spawn(call, {
    name: pathText(memory, namePtr, nameLength),
    args,
    env,
    searchPath: searchFrom(call, searchPath, pathPtr, pathLength),
    actions: fileActions(memory, actionsPtr, actions),
    ignored: ignoredSignals(memory, signalsPtr, signals, process.signals.ignored)
  }, resultPtr)
}

// ---- Waiting ------------------------------------------------------------------------------------------------------

const JOIN = { NOTHING: 0, EXIT_NORMAL: 1, EXIT_SIGNAL: 2 } as const
const NON_BLOCKING = 1
const OPTION_SIZE = 8
const STATUS_SIZE = 6

function writeChild (call: Call, pidPtr: number, pid: number | undefined): void {
  call.memory.bytes(pidPtr, OPTION_SIZE).fill(0)
  if (pid === undefined) return
  call.memory.u8(pidPtr, 1)
  call.memory.u32(unsigned(pidPtr) + 4, pid)
}

function writeStatus (call: Call, statusPtr: number, child: Process | undefined): void {
  call.memory.bytes(statusPtr, STATUS_SIZE).fill(0)
  const status = child?.status
  if (status === undefined) return
  if ('signal' in status) {
    call.memory.u8(statusPtr, JOIN.EXIT_SIGNAL)
    call.memory.u8(unsigned(statusPtr) + 4, status.signal)
  } else {
    call.memory.u8(statusPtr, JOIN.EXIT_NORMAL)
    call.memory.u16(unsigned(statusPtr) + 2, status.code & 0xffff)
  }
}

async function join (call: Call, pidPtr: number, flags: number, statusPtr: number): Promise<number> {
  const { kernel, process, memory } = call
  memory.bytes(statusPtr, STATUS_SIZE)
  memory.bytes(pidPtr, OPTION_SIZE)
  const tag = memory.readU8(pidPtr)
  if (tag > 1) return E.INVAL
  // Every child is in one process group here, so group 0 is any child.
  const wanted = tag === 1 ? memory.readU32(unsigned(pidPtr) + 4) || undefined : undefined

  const matching = (): Process[] => [...process.children].filter((child) => wanted === undefined || child.pid === wanted)
  // The child is taken in the very check that finds it, so that no second wait finds it too.
  const ended = (): Process | 'none' | undefined => {
    const children = matching()
    const child = children.find((one) => one.status !== undefined)
    if (child !== undefined) kernel.collect(child)
    return children.length === 0 ? 'none' : child
  }

  let found = ended()
  // Only a named child is asked about without waiting. For any child Wasmer waits whatever the flags say, and dash's
  // `wait` depends on it: it asks this way, then loops in a sigsuspend that makes no call, so no signal reaches it.
  if (found === undefined && wanted !== undefined && (flags & NON_BLOCKING) !== 0) {
    // The C library takes a named child with nothing to report for WNOHANG's zero.
    writeChild(call, pidPtr, wanted)
    writeStatus(call, statusPtr, undefined)
    return 0
  }
  if (found === undefined) {
    // Read by kill(): as under Wasmer, a process in waitpid passes a signal to its children.
    const waiter = process as Process & { joining?: number }
    waiter.joining = (waiter.joining ?? 0) + 1
    try {
      found = await call.wait([process], ended)
    } catch (error) {
      // A child that ended as its SIGCHLD arrived is collected, as Linux does, not answered with EINTR.
      found = ended()
      if (found === undefined || !(error instanceof PathError) || error.errno !== E.INTR) throw error
    } finally {
      waiter.joining--
    }
  }
  // Nothing is written before the wait ends: after a signal the C library calls again with the same question.
  if (found === 'none' || found === undefined) {
    writeChild(call, pidPtr, undefined)
    writeStatus(call, statusPtr, undefined)
    return E.CHILD
  }
  writeChild(call, pidPtr, found.pid)
  writeStatus(call, statusPtr, found)
  return 0
}

export const processesCalls: CallFamily = {
  proc_exec: async (call, namePtr: number, nameLength: number, argsPtr: number, argsLength: number) =>
    await replaceOrEnd(call, exec2(call, namePtr, nameLength, argsPtr, argsLength, 0, 0)),
  proc_exec2: async (call, namePtr: number, nameLength: number, argsPtr: number, argsLength: number, envPtr: number, envLength: number) =>
    await replaceOrEnd(call, exec2(call, namePtr, nameLength, argsPtr, argsLength, envPtr, envLength)),
  proc_exec3: async (call, namePtr: number, nameLength: number, argsPtr: number, argsLength: number, envPtr: number, envLength: number, searchPath: number, pathPtr: number, pathLength: number) => {
    const start = exec2(call, namePtr, nameLength, argsPtr, argsLength, envPtr, envLength)()
    return await replace(call, { ...start, searchPath: searchFrom(call, searchPath, pathPtr, pathLength) })
  },
  proc_exec4: async (call, namePtr: number, nameLength: number, argsPtr: number, argsCount: number, envPtr: number, envCount: number, searchPath: number, pathPtr: number, pathLength: number) => {
    const { memory } = call
    const budget = new Budget()
    return await replace(call, {
      name: pathText(memory, namePtr, nameLength),
      args: stringArray(memory, argsPtr, argsCount, budget),
      env: unsigned(envPtr) === 0 ? undefined : environment(stringArray(memory, envPtr, envCount, budget)),
      searchPath: searchFrom(call, searchPath, pathPtr, pathLength)
    })
  },
  proc_spawn2: async (call, namePtr: number, nameLength: number, argsPtr: number, argsLength: number, envPtr: number, envLength: number,
    actionsPtr: number, actions: number, signalsPtr: number, signals: number, searchPath: number, pathPtr: number, pathLength: number, resultPtr: number) =>
    await spawnFrom(call, () => ({
      args: listLines(text(call.memory, argsPtr, argsLength)),
      env: unsigned(envPtr) === 0 ? undefined : merged(call.process.env, environment(listLines(text(call.memory, envPtr, envLength))))
    }), namePtr, nameLength, actionsPtr, actions, signalsPtr, signals, searchPath, pathPtr, pathLength, resultPtr),
  proc_spawn3: async (call, namePtr: number, nameLength: number, argsPtr: number, argsCount: number, envPtr: number, envCount: number,
    actionsPtr: number, actions: number, signalsPtr: number, signals: number, searchPath: number, pathPtr: number, pathLength: number, resultPtr: number) =>
    await spawnFrom(call, () => {
      const budget = new Budget()
      return {
        args: stringArray(call.memory, argsPtr, argsCount, budget),
        env: unsigned(envPtr) === 0 ? undefined : environment(stringArray(call.memory, envPtr, envCount, budget))
      }
    }, namePtr, nameLength, actionsPtr, actions, signalsPtr, signals, searchPath, pathPtr, pathLength, resultPtr),
  // The older form: a folder and what 0, 1 and 2 are, and handles back instead of a number.
  proc_spawn: async (call, namePtr: number, nameLength: number, chroot: number, argsPtr: number, argsLength: number,
    preopenPtr: number, preopenLength: number, stdin: number, stdout: number, stderr: number, cwdPtr: number, cwdLength: number, resultPtr: number) => {
    const { memory, process } = call
    if (chroot !== 0 || listLines(text(memory, preopenPtr, preopenLength)).length > 0) return E.NOTSUP
    memory.bytes(resultPtr, 28).fill(0)
    const name = pathText(memory, namePtr, nameLength)
    const args = listLines(text(memory, argsPtr, argsLength))
    const stdio = await startStdio(call, [stdin, stdout, stderr], pathText(memory, cwdPtr, cwdLength))
    try {
      withinArgumentLimit(args, process.env)
      const loaded = await call.kernel.loadProgram(name, { cwd: stdio.cwd, args, wanted: () => { live(call) } })
      await stdio.fds.closeForExec()
      live(call)
      const child = call.kernel.startProcess({
        program: loaded.program, args: loaded.args, env: process.env, cwd: stdio.cwd, fds: stdio.fds, parent: process, ignoredSignals: process.signals.ignored
      })
      memory.u32(resultPtr, child.pid)
      stdio.parentEnds.forEach((fd, index) => {
        if (fd === undefined) return
        memory.u8(resultPtr + 4 + index * 8, 1)
        memory.u32(resultPtr + 8 + index * 8, fd)
      })
      return 0
    } catch (error) {
      await Promise.allSettled([stdio.fds.closeAll(), ...stdio.parentEnds.map(async (fd) => { if (fd !== undefined) await call.fds.close(fd) })])
      throw error
    }
  },
  proc_join: async (call, pidPtr: number, flags: number, statusPtr: number) => await join(call, pidPtr, flags, statusPtr),
  proc_parent: (call, pid: number, resultPtr: number) => {
    const asked = unsigned(pid) === call.process.pid ? call.process : call.kernel.processes.get(unsigned(pid))
    if (asked === undefined) return E.BADF
    // The program the site started has no parent in the family: 0, as Wasmer answers.
    call.memory.u32(resultPtr, asked.parent?.pid ?? 0)
    return 0
  }
}
