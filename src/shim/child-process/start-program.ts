// What `spawn` does after it has returned: find what the command names (a shell, a utility, a script, `node`, or a
// program of the site) and start it.

import { resolve } from 'path/posix'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { PICKED_ROOT } from '../../shim-electron/picked-paths.js'
import { refuseShim } from '../errors.js'
import type { ProgramStarter } from '../shell/run.js'
import type { SpawnProgram, SpawnStart } from '../worker/protocol.js'
import type { ChildProcess } from './child.js'
import { getOrivon } from '../orivon-global.js'
import { familyResources } from '../wasix/kernel/family-resources.js'
import { PARENT_PID } from './parent-pid.js'
import { ownPid } from './pids.js'
import { answerExit, answerVersion, nodeForkStart, parseNodeArguments, type ForkRequest, type NodeCommand, type NodeExit, type NodeInvocation } from './node-program.js'
import { loadProgram, spawnError } from './program.js'
import { startShell, utilityStart, type ShellStart } from './shell.js'
import { scriptRun } from './shebang.js'
import { environmentOf, launchChild, missingDirectory, preopensFor, spawn, type SpawnOptions } from './spawn.js'
import type { Stdio } from './stdio.js'

/** Where a child's start was asked from, past what `ChildProcess` itself holds. */
export interface ProgramRequest {
  readonly command: string
  readonly args: readonly string[]
  readonly options: SpawnOptions
  readonly cwd: string
  readonly stdio: Stdio
}

type ProgramExtra = Pick<SpawnStart, 'picks' | 'pid' | 'ppid' | 'terminal' | 'programs' | 'pipes' | 'ipc' | 'detached'>

/** One program without a shell of its own: what a shell runs for a name that is not one of its own. */
const startProgram: ProgramStarter = (command, args, options) => spawn(command, args, options)

/** Names found to have no program: an app's files are fixed for its pinned version. */
const notPrograms = new Set<string>()

async function lacksProgram (command: string, args: readonly string[]): Promise<boolean> {
  if (notPrograms.has(command)) return true
  try {
    await loadProgram(command, args)
    return false
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') return false
    // Only a server that said there is nothing there is believed for good.
    if ((error as { unanswered?: true }).unanswered !== true) notPrograms.add(command)
    return true
  }
}

/** A folder of the app named as a program: Linux answers `EACCES`, not that there is nothing there. */
async function isFolder (command: string, cwd: string): Promise<boolean> {
  if (!command.startsWith('./') && !command.startsWith('../') && !command.startsWith(`${VIRTUAL_ROOT}/`) && !command.startsWith(`${PICKED_ROOT}/`)) return false
  try {
    const fs = await import('../fs/promises.js')
    return (await fs.default.stat(resolve(cwd, command))).isDirectory()
  } catch {
    return false
  }
}

/** The JavaScript shell has three descriptors and no channel of Node's. */
function startBuiltInShell (child: ChildProcess, start: ShellStart, { stdio, options, cwd }: ProgramRequest): void {
  if (stdio.ipc || stdio.extra.length > 0) {
    child.fail(refuseShim('child_process.spawn options.stdio', 'not-applicable', "the built-in shell has stdin, stdout and stderr only; ship a shell as the program /bin/sh for more descriptors or an 'ipc' channel"))
    return
  }
  void startShell(child, start, cwd, environmentOf(options.env), startProgram)
}

/** `options.shell`, or a shell by name: the site's own program at that path where it serves one, else the built-in shell. */
export async function startShellCommand (child: ChildProcess, shell: ShellStart, request: ProgramRequest): Promise<void> {
  const path = shell.spelled.includes('/') ? shell.spelled : `/bin/${shell.spelled}`
  if (await lacksProgram(path, request.args)) { startBuiltInShell(child, shell, request); return }
  const asked = request.options.shell
  const args = !asked ? request.args : ['-c', shell.script]
  await startSiteProgram(child, { ...request, command: path, args })
}

export async function start (child: ChildProcess, request: ProgramRequest): Promise<void> {
  const { command, args, options, cwd } = request
  const utility = utilityStart(command, args, child.spawnargs[0] as string)
  // A program the app ships under a utility's name wins; with none, the utility runs.
  if (utility !== undefined && await lacksProgram(command, args)) {
    startBuiltInShell(child, utility, request)
    return
  }
  const script = utility === undefined ? await scriptRun(command, args, cwd, environmentOf(options.env)) : undefined
  if (script !== undefined) {
    if (child.stopped) return
    if ('missing' in script) child.fail(spawnError('ENOENT', command, args))
    else if ('shell' in script) startBuiltInShell(child, script.shell, request)
    else await startNode(child, request, { args: script.node, env: (each) => ({ ...each }) }, parseNodeArguments(script.node))
    return
  }
  if (await isFolder(command, cwd)) { child.fail(spawnError('EACCES', command, args)); return }
  await startSiteProgram(child, request)
}

/** What a child's `getppid` answers: whoever asked for it, or this page or Worker. */
const parentPidOf = (options: SpawnOptions): number => options[PARENT_PID] ?? ownPid()

/** Refuses pipes past stderr and Node's channel for a program that has three descriptors. */
export function checkDescriptors (program: SpawnProgram, { pipes = [], ipc }: { readonly pipes?: readonly number[], readonly ipc?: number }): void {
  if (program.kind === 'threaded' || (pipes.length === 0 && ipc === undefined)) return
  throw refuseShim('child_process.spawn options.stdio', 'not-applicable', 'a WASI preview1 or 0.2 program has stdin, stdout and stderr only; build it with WASIX for more descriptors or an IPC channel')
}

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
  if (options.cwd !== undefined && !(options.inPage !== undefined && cwd.startsWith(`${VIRTUAL_ROOT}/`)) && await missingDirectory(cwd)) { child.fail(spawnError('ENOENT', command, args)); return undefined }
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

/** A WebAssembly program the site serves. */
async function startSiteProgram (child: ChildProcess, request: ProgramRequest): Promise<void> {
  const asked = await programRequest(child, request)
  if (asked === undefined) return
  const { env, preopens, extra } = asked
  const { command, args } = request
  await launchChild(
    child,
    `child_process ${command}`,
    { type: 'spawn', command, args: child.spawnargs, env, preopens, ...extra },
    async () => {
      const program = await loadProgram(command, args)
      checkDescriptors(program, extra)
      const resources = program.kind === 'threaded' ? { resources: await familyResources(getOrivon()) } : {}
      return { type: 'spawn', program, args: child.spawnargs, env, preopens, ...extra, ...resources }
    }
  )
}

/** `node` as the program: a fork of the script, or of the runner for what has no script of the site. */
export async function startNode (child: ChildProcess, { command, args, options, cwd, stdio }: ProgramRequest, node: NodeCommand, invocation: NodeInvocation): Promise<void> {
  if (options.cwd !== undefined && await missingDirectory(cwd)) { child.fail(spawnError('ENOENT', command, args)); return }
  if (invocation.version === true && invocation.refusal === undefined) { if (!child.stopped) answerVersion(child); return }
  let request: ForkRequest | NodeExit
  try {
    request = await nodeForkStart(invocation, {
      command,
      args,
      env: node.env(environmentOf(options.env)),
      cwd,
      ipc: stdio.ipc,
      serialization: options.serialization ?? 'json',
      argv0: child.spawnargs[0] as string,
      pid: child.pid as number,
      ppid: parentPidOf(options)
    })
  } catch (error) {
    child.fail(error as Error)
    return
  }
  if ('exit' in request) { if (!child.stopped) answerExit(child, '', request.stderr, request.exit); return }
  const fork = { ...request, pipes: stdio.extra.map(({ fd }) => fd) }
  await launchChild(child, `child_process node ${new URL(fork.url).pathname}`, fork, () => fork)
}
