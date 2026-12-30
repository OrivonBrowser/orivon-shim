// What `spawn` does after it has returned: find what the command names (a shell, a utility, a script, `node`, or a
// program of the site) and start it.

import { resolve } from 'path/posix'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { PICKED_ROOT } from '../../shim-electron/picked-paths.js'
import { refuseShim } from '../errors.js'
import type { ProgramStarter } from '../shell/run.js'
import type { SpawnProgram } from '../worker/protocol.js'
import type { ChildProcess } from './child.js'
import { getOrivon } from '../orivon-global.js'
import { computerStarted } from '../worker/computer-start.js'
import { familyResources } from '../wasix/kernel/family-resources.js'
import { answerExit, answerVersion, nodeForkStart, parseNodeArguments, type ForkRequest, type NodeCommand, type NodeExit, type NodeInvocation } from './node-program.js'
import { loadProgram, spawnError } from './program.js'
import { shellStart, startShell, utilityStart, type ShellStart } from './shell.js'
import { startSet } from './set-program.js'
import { scriptRun } from './shebang.js'
import { environmentOf, launchChild, missingDirectory, spawn } from './spawn.js'
import { parentPidOf, programRequest, type ProgramRequest } from './program-request.js'

export { programRequest, type ProgramRequest }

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

/** The first bytes of what no shell reads: a WebAssembly module, and the native formats. */
const BINARY: readonly string[] = ['\0asm', '\x7fELF', 'MZ', '\xcf\xfa\xed\xfe', '\xce\xfa\xed\xfe', '\xca\xfe\xba\xbe']

/**
 * What a path in the app's folders comes to that starts no program by itself, as Linux says it: the code it fails with, or
 * `text`, a file that may run and has no first line that names what runs it, which `execvp` hands to `/bin/sh`.
 */
async function refusedIn (command: string, cwd: string): Promise<'EACCES' | 'ENOTDIR' | 'ENOEXEC' | 'text' | undefined> {
  if (!command.startsWith('./') && !command.startsWith('../') && !command.startsWith(`${VIRTUAL_ROOT}/`) && !command.startsWith(`${PICKED_ROOT}/`)) return undefined
  const { default: fs } = await import('../fs/promises.js')
  const path = resolve(cwd, command)
  try {
    const about = await fs.stat(path)
    if (about.isDirectory() || !about.isFile() || (about.mode & 0o111) === 0) return 'EACCES'
    const handle = await fs.open(path, 'r')
    try {
      const head = new Uint8Array(4)
      await handle.read(head, 0, head.length, 0)
      const start = String.fromCharCode(...head)
      return BINARY.some((magic) => start.startsWith(magic)) ? 'ENOEXEC' : 'text'
    } finally { await handle.close() }
  } catch (error) {
    return (error as { code?: unknown }).code === 'ENOTDIR' ? 'ENOTDIR' : undefined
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
  let script: Awaited<ReturnType<typeof scriptRun>>
  try {
    script = utility === undefined ? await scriptRun(command, args, cwd, environmentOf(options.env)) : undefined
  } catch (error) {
    child.fail(spawnError('ENOENT', command, args, String((error as Error)?.message ?? error)))
    return
  }
  if (script !== undefined) {
    if (child.stopped) return
    if ('missing' in script) child.fail(spawnError('ENOENT', command, args))
    else if ('set' in script) startSet(child, script.set, request)
    else if ('shell' in script) startBuiltInShell(child, script.shell, request)
    else await startNode(child, request, { args: script.node, env: (each) => ({ ...each }) }, parseNodeArguments(script.node))
    return
  }
  const refused = await refusedIn(command, cwd)
  // One the site serves at that path is its program, whatever a file of the folder with its name is.
  if (refused !== undefined && await lacksProgram(command, args)) {
    if (child.stopped) return
    const script = [resolve(cwd, command), ...args]
    const shell = refused === 'text' ? shellStart('/bin/sh', script, undefined) : undefined
    if (shell !== undefined) await startShellCommand(child, shell, { ...request, command: '/bin/sh', args: script, argv: ['/bin/sh', ...script] })
    else child.fail(refused === 'ENOEXEC' ? spawnError(refused, command, args, 'a program starts from the files the site serves, not from the app\'s folder') : spawnError(refused as 'EACCES', command, args))
    return
  }
  await startSiteProgram(child, request)
}

/** Refuses pipes past stderr and Node's channel for a program that has three descriptors. */
export function checkDescriptors (program: SpawnProgram, { pipes = [], ipc }: { readonly pipes?: readonly number[], readonly ipc?: number }): void {
  if (program.kind === 'threaded' || (pipes.length === 0 && ipc === undefined)) return
  throw refuseShim('child_process.spawn options.stdio', 'not-applicable', 'a WASI preview1 or 0.2 program has stdin, stdout and stderr only; build it with WASIX for more descriptors or an IPC channel')
}

/** A WebAssembly program the site serves. */
async function startSiteProgram (child: ChildProcess, request: ProgramRequest): Promise<void> {
  const asked = await programRequest(child, request)
  if (asked === undefined) return
  const { env, preopens, extra } = asked
  const { command, args, argv = child.spawnargs } = request
  await launchChild(
    child,
    `child_process ${command}`,
    { type: 'spawn', command, args: argv, env, preopens, ...extra },
    async () => {
      const program = await loadProgram(command, args)
      checkDescriptors(program, extra)
      const resources = program.kind === 'threaded' ? { resources: await familyResources(getOrivon(), () => !child.stopped), started: await computerStarted() } : {}
      return { type: 'spawn', program, args: argv, env, preopens, ...extra, ...resources }
    }
  )
}

/** `node` as the program: a fork of the script, or of the runner for what has no script of the site. */
export async function startNode (child: ChildProcess, { command, args, options, cwd, stdio }: ProgramRequest, node: NodeCommand, invocation: NodeInvocation): Promise<void> {
  const wrong = options.cwd !== undefined ? await missingDirectory(cwd) : undefined
  if (wrong !== undefined) { child.fail(spawnError(wrong, command, args)); return }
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
