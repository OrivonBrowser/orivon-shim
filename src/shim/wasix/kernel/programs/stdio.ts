// What `proc_spawn` makes of the child's descriptors 0, 1 and 2: the caller's own, nothing, or a pipe whose other end
// the caller gets.

import { resolve } from 'path/posix'
import { pipesCalls } from '../calls/pipes.js'
import type { Call, DescriptorTable } from '../types.js'
import { answered, scratch } from './as-child.js'
import { applyActions } from './spawn.js'

const MODE = { PIPED: 0, INHERIT: 1 } as const
const RIGHTS = 0xffffffffffffffffn

export interface Stdio {
  readonly fds: DescriptorTable
  readonly cwd: string
  /** The caller's ends of the pipes, by the child's descriptor. */
  readonly parentEnds: ReadonlyArray<number | undefined>
}

export async function startStdio (call: Call, modes: readonly number[], folder: string): Promise<Stdio> {
  const cwd = resolve(call.process.cwd, folder)
  const fds = call.fds.copy()
  const parentEnds: Array<number | undefined> = []
  try {
    for (const [target, mode] of modes.entries()) {
      if (mode === MODE.INHERIT) continue
      if (mode === MODE.PIPED) {
        const inside = scratch(call, call.fds, cwd)
        const readAt = inside.place()
        const writeAt = inside.place()
        await answered(pipesCalls.fd_pipe, inside.call, readAt, writeAt)
        const childReads = target === 0
        const childEnd = inside.read(childReads ? readAt : writeAt)
        let parentEnd = inside.read(childReads ? writeAt : readAt)
        await fds.set(target, call.fds.need(childEnd).file)
        await call.fds.close(childEnd)
        // The caller's end takes the lowest number, as under Wasmer.
        if (parentEnd > childEnd) {
          await call.fds.move(parentEnd, childEnd)
          parentEnd = childEnd
        }
        parentEnds[target] = parentEnd
      } else {
        await applyActions(call, [{
          op: 2, fd: target, source: 0, path: '/dev/null', lookup: 1, oflags: 0, rightsBase: RIGHTS, rightsInheriting: RIGHTS, fdflags: 0, fdflagsExt: 0
        }], fds, cwd)
      }
    }
    return { fds, cwd, parentEnds }
  } catch (error) {
    for (const fd of parentEnds) if (fd !== undefined) try { await call.fds.close(fd) } catch {}
    await fds.closeAll()
    throw error
  }
}
