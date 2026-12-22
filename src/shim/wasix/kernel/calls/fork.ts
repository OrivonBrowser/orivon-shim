// Copying a running program: the kernel's half of fork. The calling thread has unwound its stack into the program's memory
// (guest/local/stack.ts), so a copy of that memory holds everything the child needs to go on from the same call.

import { Errno } from '../../../wasi/errno.js'
import { PathError } from '../../../wasi/fds.js'
import type { Entry } from '../../messages.js'
import type { Call, CallFamily, Program } from '../types.js'

const PAGE = 65_536
const NOMEM = 48

/** A new shared memory with the pages of `memory` and the limit the program imports it with. */
function copyMemory (call: Call, program: Program, memory: WebAssembly.Memory): WebAssembly.Memory {
  const imported = program.info.imports.find((entry) => entry.kind === 'memory')
  const maximum = imported?.kind === 'memory' ? imported.limits.maximum : undefined
  const pages = memory.buffer.byteLength / PAGE
  let copy: WebAssembly.Memory
  try {
    copy = new call.kernel.options.wasm.Memory({ initial: pages, maximum: maximum ?? pages, shared: true })
  } catch {
    throw new PathError(NOMEM)
  }
  new Uint8Array(copy.buffer).set(new Uint8Array(memory.buffer))
  return copy
}

/** Where the child goes on: the same entry as the thread that forked, rewound. */
function childEntry (entry: Entry, saved: Uint8Array): Entry {
  let started = entry
  while (started.kind === 'rewind') started = started.entry
  return { kind: 'rewind', entry: started, stack: { memory: undefined, frames: saved, globals: {} }, value: Errno.SUCCESS }
}

export const forkCalls: CallFamily = {
  // Only the calling thread goes on in the child: the others' stacks are copied with the memory and never run.
  $fork_copy: (call, pidAt: number, from: number, length: number) => {
    const { process, thread, kernel } = call
    const saved = call.memory.bytes(from, length).slice()
    // The child reads its own number as 0 from the copy.
    call.memory.u32(pidAt, 0)
    const child = kernel.startProcess({
      program: process.program,
      args: process.args,
      env: process.env,
      cwd: process.cwd,
      fds: process.fds.copy(),
      parent: process,
      ignoredSignals: process.signals.ignored,
      memory: copyMemory(call, process.program, process.rawMemory),
      entry: childEntry(thread.entry, saved)
    })
    call.memory.u32(pidAt, child.pid)
    return Errno.SUCCESS
  }
}
