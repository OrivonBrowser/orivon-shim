// What a program asks about itself, and its end: arguments, environment, exit.

import type { Entry } from '../../messages.js'
import { E } from '../errno.js'
import type { KernelProcess } from '../process.js'
import { argumentBytes } from '../programs/arguments.js'
import type { Call, CallFamily } from '../types.js'
import { NEVER } from '../types.js'

function sizes (call: Call, list: readonly string[], countPtr: number, bytesPtr: number): number {
  const bytes = list.reduce((sum, text) => sum + argumentBytes(text).length + 1, 0)
  call.memory.u32(countPtr, list.length)
  call.memory.u32(bytesPtr, bytes)
  return E.SUCCESS
}

/** The pointers at `tablePtr`, the strings one after another at `bufferPtr`, each ended by a zero. The last block a program asked for is the one `main` has. */
function strings (call: Call, which: 'args' | 'env', tablePtr: number, bufferPtr: number): number {
  const list = call.process[which]
  let at = bufferPtr >>> 0
  list.forEach((text, index) => {
    const bytes = argumentBytes(text)
    call.memory.u32((tablePtr >>> 0) + index * 4, at)
    const room = call.memory.bytes(at, bytes.length + 1)
    room.set(bytes)
    room[bytes.length] = 0
    at += bytes.length + 1
  })
  ;(call.process as KernelProcess).startText[which] = { start: bufferPtr >>> 0, end: at }
  return E.SUCCESS
}

/** The program's own entry, under any copy made of it. */
function startedBy (entry: Entry): Entry {
  return entry.kind === 'rewind' ? startedBy(entry.entry) : entry
}

export const programCalls: CallFamily = {
  // The entry function returned: `main` ends the program with status 0, a thread's ends the thread.
  $ended: (call) => {
    // A vfork child that returns from main ends the program that lent it the thread, which nothing else would resume.
    if (startedBy(call.thread.entry).kind === 'main') call.kernel.endProcess(call.thread.process, { code: 0 })
    else call.kernel.endThread(call.thread)
    return NEVER
  },
  args_sizes_get: (call, countPtr: number, bytesPtr: number) => sizes(call, call.process.args, countPtr, bytesPtr),
  args_get: (call, tablePtr: number, bufferPtr: number) => strings(call, 'args', tablePtr, bufferPtr),
  environ_sizes_get: (call, countPtr: number, bytesPtr: number) => sizes(call, call.process.env, countPtr, bytesPtr),
  environ_get: (call, tablePtr: number, bufferPtr: number) => strings(call, 'env', tablePtr, bufferPtr),
  proc_exit: (call, code: number) => {
    // exit (not _exit) in a vfork child of the exceptions build is undefined: Wasmer ends the whole program with 129.
    if (call.thread.borrowed !== undefined) call.kernel.endProcess(call.thread.process, { code: 129 })
    else call.kernel.endProcess(call.process, { code: code >>> 0 })
    return NEVER
  },
  proc_id: (call, pidPtr: number) => {
    call.memory.u32(pidPtr, call.process.pid)
    return E.SUCCESS
  }
}
