// Copying a running program: the kernel's half of fork and vfork. A fork's calling thread has unwound its stack into the
// program's memory (guest/local/stack.ts), so a copy of that memory holds everything the child needs to go on from the
// same call. A vfork's child has no thread of its own: the caller's thread answers as it until it execs or leaves.

import type { KernelProcess } from '../process.js'
import { Errno } from '../../../wasi/errno.js'
import { PathError } from '../../../wasi/fds.js'
import { holdUntilReady } from '../early-signals.js'
import { giveBack, lend } from '../lend.js'
import { callerSignals, processSignals, threadSignals } from '../signal-state.js'
import { catches } from '../signals.js'
import { bytesHeld, pagesHeld, sayPages } from '../../memory-size.js'
import type { Entry } from '../../messages.js'
import { live } from '../call.js'
import { E } from '../errno.js'
import { forkLibraries, rebuiltLibraries } from './libraries.js'
import { programToShare } from '../programs/index.js'
import { maximumFor } from '../process.js'
import { mappingsFor } from '../shared/mappings.js'
import { usesArena } from '../shared/program.js'
import { NEVER, type Call, type CallFamily, type ExitStatus, type Process, type Program } from '../types.js'

const PAGE = 65_536

/** A new shared memory with the pages the program has of `memory` and the limit the program imports it with. */
export function copyMemory (call: Call, program: Program, memory: WebAssembly.Memory): WebAssembly.Memory {
  const imported = program.info.imports.find((entry) => entry.kind === 'memory')
  const maximum = maximumFor(program, imported?.kind === 'memory' ? imported.limits.maximum : undefined)
  // Read once: another thread may grow the memory meanwhile, and a second read is longer than the copy.
  const pages = pagesHeld(memory, program.info.sizePage)
  let copy: WebAssembly.Memory
  try {
    copy = new call.kernel.options.wasm.Memory({ initial: pages, maximum, shared: true })
  } catch {
    throw new PathError(E.NOMEM)
  }
  copyWritten(memory.buffer, copy.buffer)
  // What the word says may be that later size.
  sayPages(copy, program.info.sizePage, pages)
  return copy
}

/** 64 KiB of 8-byte words: what is looked at before it is copied. */
const CHUNK = 8192

/**
 * Copies what is not zero. A new memory is all zeros, and most of a program's is (its stack, the room for its heap), so
 * leaving that unwritten costs a few times less than writing it, and takes no page of this computer's.
 */
function copyWritten (from: ArrayBufferLike, to: ArrayBufferLike): void {
  const target = new BigInt64Array(to)
  const source = new BigInt64Array(from, 0, target.length)
  for (let start = 0; start < source.length; start += CHUNK) {
    const end = Math.min(start + CHUNK, source.length)
    let at = start
    while (at < end && source[at] === 0n) at++
    if (at < end) target.set(source.subarray(at, end), at)
  }
}

/** Where the child goes on: the same entry as the thread that forked, rewound. */
function childEntry (entry: Entry, saved: Uint8Array): Entry {
  let started = entry
  while (started.kind === 'rewind') started = started.entry
  return { kind: 'rewind', entry: started, stack: { frames: saved }, value: Errno.SUCCESS }
}

/** A child blocks what the thread that made it blocks, and reaps its own children as its parent does. */
export function inheritSignals (call: Call, child: Process): void {
  const { blocked } = callerSignals(call.thread)
  if (blocked !== 0n) for (const thread of child.threads.values()) threadSignals(thread).blocked = blocked
  if (processSignals(call.process).reaps) processSignals(child).reaps = true
}

/** A child with copies of the descriptors, folder, environment and ignored signals of the process that makes it. */
function startChild (call: Call, start: { memory: WebAssembly.Memory, entry?: Entry, threadless?: boolean, prepare?: ((child: Process) => void) | undefined }): Process {
  const { process, kernel, thread } = call
  const fds = call.fds.copy()
  try {
    const child = kernel.startProcess({
      program: process.program,
      args: process.args,
      env: process.env,
      cwd: process.cwd,
      fds,
      parent: process,
      ignoredSignals: process.signals.ignored,
      // A borrowing child has no thread to give them to, and one that it forks has those of the thread it borrows.
      libraries: start.memory === process.rawMemory ? undefined : thread.process.libraries,
      ...start,
      prepare: (made) => {
        inheritSignals(call, made)
        start.prepare?.(made)
      }
    })
    // Its memory is a copy, or the same one: what the parent's library told the kernel still stands.
    ;(child as KernelProcess).cwdMoved = (process as KernelProcess).cwdMoved
    ;(child as KernelProcess).startText = { ...(process as KernelProcess).startText }
    return child
  } catch (error) {
    // A family that is full: the copies must not keep a pipe open.
    void fds.closeAll()
    throw error
  }
}

/** vfork: the child shares the parent's memory, and the caller's thread answers as it until it leaves. */
function borrow (call: Call, pidAt: number): number {
  const { thread, process } = call
  call.memory.u32(pidAt, 0)
  const child = startChild(call, { memory: process.rawMemory, threadless: true })
  call.memory.u32(pidAt, child.pid)
  if (catches(process)) holdUntilReady(child, true)
  lend(call.kernel, thread, child)
  // A child with no thread of its own ends with the program that lends it one.
  const gone = (): void => { call.kernel.endProcess(child, PARENT_ENDED) }
  process.cleanups.add(gone)
  child.cleanups.add(() => { process.cleanups.delete(gone) })
  return Errno.SUCCESS
}

const PARENT_ENDED: ExitStatus = { signal: 9 }

export const forkCalls: CallFamily = {
  $fork_borrow: borrow,
  proc_fork_env: borrow,

  // A first shared mapping: the program is compiled again with the arena and its thread goes on in that.
  $share_memory: async (call, from: number, length: number) => {
    const { process, thread } = call
    // What the library does before a first thread, in a program that was started with the arena.
    if (usesArena(process.program)) return Errno.SUCCESS
    // Another thread would go on in the module that has no arena.
    if (process.threads.size !== 1) return Errno.BUSY
    const saved = call.memory.bytes(from, length).slice()
    const program = await programToShare(call.kernel, process.program)
    if (thread.ended || process.status !== undefined) return NEVER
    if (process.threads.size !== 1) return Errno.BUSY
    rebuiltLibraries(process, program)
    call.kernel.rebuildThread(thread, program, childEntry(thread.entry, saved))
    return NEVER
  },

  // A vfork child leaves and its parent's thread goes on; any other program ends.
  proc_exit2: (call, code: number) => {
    const { thread } = call
    const child = thread.borrowed
    call.kernel.endProcess(child ?? call.process, { code: code >>> 0 })
    if (child === undefined) return NEVER
    giveBack(call.kernel, thread)
    return Errno.SUCCESS
  },

  // Only the calling thread goes on in the child: the others' stacks are copied with the memory and never run. A vfork child
  // may ask too: its number, folder and descriptors are its own, and what belongs to the memory is its parent's.
  $fork_copy: async (call, pidAt: number, from: number, length: number) => {
    const { process, thread } = call
    const saved = call.memory.bytes(from, length).slice()
    // The child reads its own number as 0 from the copy.
    call.memory.u32(pidAt, 0)
    // Held before the child runs: its first call may be the registration that ends the holding.
    const prepare = (made: Process): void => {
      if (catches(process)) holdUntilReady(made, false)
      const owner = thread.process
      mappingsFor(call.kernel).fork(owner, made)
      if (process !== owner) mappingsFor(call.kernel).fork(process, made)
      owner.followed?.fork(made, made.memory)
      forkLibraries(owner, made)
    }
    const memory = await call.kernel.withMemory(() => copyMemory(call, process.program, process.rawMemory), bytesHeld(process) / PAGE)
    live(call)
    const child = startChild(call, { memory, entry: childEntry(thread.entry, saved), prepare })
    call.memory.u32(pidAt, child.pid)
    return Errno.SUCCESS
  }
}
