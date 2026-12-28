// A file action of `posix_spawn` is the same act as a call the program could make itself: opening a file, changing
// folder, making a pipe. This answers such a call for a table and a folder that no running thread has yet, by handing
// the other part's own function a memory with the path written in it.

import { bytesOfText } from '../../../fs/name-bytes.js'
import { GuestMemory } from '../../../wasi/memory.js'
import { PathError } from '../../../wasi/fds.js'
import type { Call, CallFunction, DescriptorTable, Process } from '../types.js'
import { NEVER } from '../types.js'
import { E } from '../errno.js'

export interface Scratch {
  /** The call, answered for a process that holds these descriptors and works in this folder. */
  readonly call: Call
  /** Writes `value` in the scratch memory: its address and its length in bytes. */
  text (value: string): readonly [number, number]
  /** An address a call may write an answer to. */
  place (bytes?: number): number
  read (ptr: number): number
  /** Where the folder of this process is now. */
  cwd (): string
}

const PAGE = 1 << 16

export function scratch (call: Call, fds: DescriptorTable, cwd: string): Scratch {
  const memory = new GuestMemory()
  // Not a `WebAssembly.Memory`: each reserves addresses a browser runs out of at some 120 programs.
  memory.bind({ buffer: new ArrayBuffer(PAGE) } as WebAssembly.Memory)
  let next = 8
  const place = (bytes = 8): number => {
    const at = next
    next = at + ((bytes + 7) & ~7)
    if (next > PAGE) throw new PathError(E['2BIG'])
    return at
  }
  const process = Object.assign(Object.create(call.process) as Process, { fds, cwd })
  return {
    call: { kernel: call.kernel, process, fds, thread: call.thread, memory, wait: async (sources, check, options) => await call.wait(sources, check, options) },
    text (value) {
      const bytes = bytesOfText(value)
      const at = place(bytes.length + 1)
      memory.bytes(at, bytes.length).set(bytes)
      return [at, bytes.length]
    },
    place,
    read: (ptr) => memory.readU32(ptr),
    cwd: () => process.cwd
  }
}

/** Runs another part's function and throws the errno it answers. */
export async function answered (answerer: CallFunction | undefined, call: Call, ...args: ReadonlyArray<number | bigint>): Promise<void> {
  if (answerer === undefined) throw new PathError(E.NOTSUP)
  const errno = await answerer(call, ...args as never[])
  if (errno !== 0 && errno !== NEVER) throw new PathError(errno)
}
