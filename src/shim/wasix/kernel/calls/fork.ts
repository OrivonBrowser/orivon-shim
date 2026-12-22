// Copying a running program: the kernel's half of fork and vfork. A fork's calling thread has unwound its stack into the
// program's memory (guest/local/stack.ts), so a copy of that memory holds everything the child needs to go on from the
// same call. A vfork's child has no thread of its own: the caller's thread answers as it until it execs or leaves.

import { Errno } from '../../../wasi/errno.js'
import { PathError } from '../../../wasi/fds.js'
import type { Entry } from '../../messages.js'
import { E } from '../errno.js'
import { NEVER, type Call, type CallFamily, type ExitStatus, type Process, type Program } from '../types.js'

const PAGE = 65_536

/** A new shared memory with the pages of `memory` and the limit the program imports it with. */
function copyMemory (call: Call, program: Program, memory: WebAssembly.Memory): WebAssembly.Memory {
  const imported = program.info.imports.find((entry) => entry.kind === 'memory')
  const maximum = imported?.kind === 'memory' ? imported.limits.maximum : undefined
  // Read once: another thread may grow the memory meanwhile, and a second read is longer than the copy.
  const from = memory.buffer
  const pages = from.byteLength / PAGE
  let copy: WebAssembly.Memory
  try {
    copy = new call.kernel.options.wasm.Memory({ initial: pages, maximum: maximum ?? pages, shared: true })
  } catch {
    throw new PathError(E.NOMEM)
  }
  copyWritten(from, copy.buffer)
  return copy
}

/** 64 KiB of 8-byte words: what is looked at before it is copied. */
const CHUNK = 8192

/**
 * Copies what is not zero. A new memory is all zeros, and most of a program's is (its stack, the room for its heap), so
 * leaving that unwritten costs a few times less than writing it, and takes no page of this computer's.
 */
function copyWritten (from: ArrayBufferLike, to: ArrayBufferLike): void {
  const source = new BigInt64Array(from)
  const target = new BigInt64Array(to)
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

/** A child with copies of the descriptors, folder, environment and ignored signals of the process that makes it. */
function startChild (call: Call, start: { memory: WebAssembly.Memory, entry?: Entry, threadless?: boolean }): Process {
  const { process, kernel } = call
  const fds = call.fds.copy()
  try {
    return kernel.startProcess({
      program: process.program,
      args: process.args,
      env: process.env,
      cwd: process.cwd,
      fds,
      parent: process,
      ignoredSignals: process.signals.ignored,
      ...start
    })
  } catch (error) {
    // A family that is full: the copies must not keep a pipe open.
    void fds.closeAll()
    throw error
  }
}

/** vfork: the child shares the parent's memory, and the caller's thread answers as it until it leaves. */
function borrow (call: Call, pidAt: number): number {
  const { thread, process } = call
  if (thread.borrowed !== undefined) return Errno.NOTSUP
  call.memory.u32(pidAt, 0)
  const child = startChild(call, { memory: process.rawMemory, threadless: true })
  call.memory.u32(pidAt, child.pid)
  thread.borrowed = child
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

  // A vfork child leaves and its parent's thread goes on; any other program ends.
  proc_exit2: (call, code: number) => {
    const { thread } = call
    const child = thread.borrowed
    call.kernel.endProcess(child ?? call.process, { code: code >>> 0 })
    if (child === undefined) return NEVER
    thread.borrowed = undefined
    return Errno.SUCCESS
  },

  // Only the calling thread goes on in the child: the others' stacks are copied with the memory and never run.
  $fork_copy: (call, pidAt: number, from: number, length: number) => {
    const { process, thread } = call
    const saved = call.memory.bytes(from, length).slice()
    // The child reads its own number as 0 from the copy.
    call.memory.u32(pidAt, 0)
    const child = startChild(call, { memory: copyMemory(call, process.program, process.rawMemory), entry: childEntry(thread.entry, saved) })
    call.memory.u32(pidAt, child.pid)
    return Errno.SUCCESS
  }
}
