// What a start of one of the site's programs asks for, and what it hands the Worker that runs it.

import { VIRTUAL_ROOT } from '../virtual-root.js'
import type { SpawnStart } from '../worker/protocol.js'
import type { ChildProcess } from './child.js'
import { missingDirectory, preopensFor } from './launch-here.js'
import { PARENT_PID } from './parent-pid.js'
import { ownPid } from './pids.js'
import { spawnError } from './program.js'
import { environmentOf } from './spawn-options.js'
import type { SpawnOptions } from './spawn.js'
import type { Stdio } from './stdio.js'

/** Where a child's start was asked from, past what `ChildProcess` itself holds. */
export interface ProgramRequest {
  readonly command: string
  readonly args: readonly string[]
  /** What the program is started with, its name first, where that is not what the caller asked for. */
  readonly argv?: readonly string[]
  readonly options: SpawnOptions
  readonly cwd: string
  readonly stdio: Stdio
}

type ProgramExtra = Pick<SpawnStart, 'picks' | 'pid' | 'ppid' | 'terminal' | 'programs' | 'pipes' | 'ipc' | 'detached'>

/** What a child's `getppid` answers: whoever asked for it, or this page or Worker. */
export const parentPidOf = (options: SpawnOptions): number => options[PARENT_PID] ?? ownPid()

/** What a spawn of one of the site's programs hands its Worker, past the program itself; `undefined` once the child has failed for where it was to start. */
export async function programRequest (child: ChildProcess, { command, args, options, cwd, stdio }: ProgramRequest): Promise<{ readonly env: Record<string, string>, readonly preopens: Record<string, string>, readonly extra: ProgramExtra } | undefined> {
  let preopens: Record<string, string>
  try {
    preopens = preopensFor(cwd)
  } catch {
    child.fail(spawnError('ENOENT', command, args, `cwd ${cwd} is outside the app's files`))
    return undefined
  }
  // A folder of the app's source tree may be asked for before anything has made it: a program in a page has it made.
  const wrong = options.cwd !== undefined && !(options.inPage !== undefined && cwd.startsWith(`${VIRTUAL_ROOT}/`)) ? await missingDirectory(cwd) : undefined
  if (wrong !== undefined) { child.fail(spawnError(wrong, command, args)); return undefined }
  // Node's own variables for its channel. A program is handed JSON lines whatever `serialization` asks for the parent's side.
  const channel = stdio.ipc && stdio.ipcFd !== undefined ? { NODE_CHANNEL_FD: String(stdio.ipcFd), NODE_CHANNEL_SERIALIZATION_MODE: 'json' } : {}
  const env = { ...environmentOf(options.env), ...channel }
  const pipes = stdio.extra.map(({ fd }) => fd)
  const extra: ProgramExtra = {
    picks: true,
    ...(child.pid === undefined ? {} : { pid: child.pid, ppid: parentPidOf(options) }),
    ...(options.terminal === undefined ? {} : { terminal: options.terminal }),
    ...(options.programs === undefined ? {} : { programs: options.programs }),
    ...(pipes.length === 0 ? {} : { pipes }),
    ...(stdio.ipc && stdio.ipcFd !== undefined ? { ipc: stdio.ipcFd } : {}),
    ...(options.detached === true ? { detached: true as const } : {})
  }
  return { env, preopens, extra }
}
