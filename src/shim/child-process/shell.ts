// The child of a command that goes to a shell (../shell/): `exec`, `options.shell`, `sh -c`, and a utility such as
// `ls` spawned by name where the app ships no program of that name.

import { resolve } from 'path/posix'
import fsp from '../fs/promises.js'
import { shellWorker, type ProgramStarter, type ShellRequest } from '../shell/run.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import type { ChildProcess } from './child.js'
import { spawnError } from './program.js'

/** What `ls`, `grep` and the rest are named: the shell's utilities (../shell/tests/utilities.test.ts holds the two equal). */
export const UTILITIES = new Set([
  'echo', 'cat', 'printf', 'ls', 'mkdir', 'mktemp', 'rmdir', 'touch', 'rm', 'cp', 'mv', 'ln', 'chmod', 'pwd', 'readlink', 'head', 'tail', 'wc', 'stat',
  'grep', 'fgrep', 'egrep', 'rg', 'sed', 'awk', 'sort', 'uniq', 'comm', 'cut', 'paste', 'tr', 'rev', 'nl', 'fold', 'expand', 'unexpand', 'strings',
  'split', 'column', 'join', 'tee', 'find', 'basename', 'dirname', 'tree', 'du', 'env', 'printenv', 'xargs', 'true', 'false', 'yes', 'clear', 'jq',
  'base64', 'diff', 'date', 'sleep', 'timeout', 'seq', 'expr', 'md5sum', 'sha1sum', 'sha256sum', 'file', 'which', 'tac', 'hostname', 'whoami', 'od',
  'gzip', 'gunzip', 'zcat', 'uname', 'tar'
])

const SHELLS = /^(?:\/(?:usr\/)?bin\/)?(sh|bash|dash)$/

/** `/bin/ls` and `ls` name the utility `ls`; any other path does not. */
export function utilityNamed (command: string): string | undefined {
  const name = /^(?:\/(?:usr\/)?bin\/)?([^/]+)$/.exec(command)?.[1]
  return name !== undefined && UTILITIES.has(name) ? name : undefined
}

export type ShellStart = Omit<ShellRequest, 'cwd' | 'env'>

const quote = (text: string): string => `'${text.replace(/'/g, "'\\''")}'`

/** `sh [-ex] -c script [name args...]`, `sh file args...` and `sh` reading its input. */
function shellArguments (spelled: string, args: readonly string[]): ShellStart {
  const shell = spelled.endsWith('bash') ? 'bash' : 'sh'
  let index = 0
  let command = false
  let options = ''
  while (args[index]?.startsWith('-') === true && (args[index] as string).length > 1) {
    const flags = (args[index++] as string).slice(1)
    if (flags === '-') break
    command ||= flags.includes('c')
    options += flags.replace(/[^eux]/g, '')
  }
  const rest = args.slice(index)
  const prefix = options === '' ? '' : `set -${options}; `
  const base = { shell, spelled, line: 1, argv0: spelled } as const
  if (command) {
    const [script = '', argv0, ...positional] = rest
    const set = positional.length === 0 ? '' : `set -- ${positional.map(quote).join(' ')}; `
    return { ...base, argv0: argv0 ?? spelled, script: `${prefix}${set}${script}` }
  }
  return rest.length === 0 ? { ...base, script: `${prefix}bash` } : { ...base, script: `${prefix}bash ${rest.map(quote).join(' ')}` }
}

/** The shell start `spawn(command, args, options)` asks for by itself: `options.shell`, or a shell by name. */
export function shellStart (command: string, args: readonly string[], shell: boolean | string | undefined): ShellStart | undefined {
  if (shell !== undefined && shell !== false && shell !== '') {
    const spelled = typeof shell === 'string' ? shell : '/bin/sh'
    // Node joins the command and its arguments with spaces and hands the line to the shell, unquoted.
    const script = [command, ...args].join(' ')
    return { shell: spelled.endsWith('bash') ? 'bash' : 'sh', spelled, line: 1, argv0: spelled, script }
  }
  return SHELLS.test(command) ? shellArguments(command, args) : undefined
}

/** A utility by name with its argument list: nothing of the list is parsed. */
export function utilityStart (command: string, args: readonly string[], argv0: string): ShellStart | undefined {
  const name = utilityNamed(command)
  return name === undefined ? undefined : { shell: 'sh', spelled: '/bin/sh', line: 1, argv0, script: name, argv: args }
}

/** Attaches the shell to `child`; a `cwd` that is no folder is the spawn failure Node reports. */
export async function startShell (child: ChildProcess, start: ShellStart, cwd: string | undefined, env: Record<string, string>, startProgram: ProgramStarter): Promise<void> {
  const process = (globalThis as { process?: { cwd?: () => string } }).process
  const current = process?.cwd?.()
  const base = current === VIRTUAL_ROOT || current?.startsWith(`${VIRTUAL_ROOT}/`) === true ? current : VIRTUAL_ROOT
  const directory = resolve(base, cwd ?? '.')
  const found = await fsp.stat(directory).then((stats) => (stats as { isDirectory: () => boolean }).isDirectory(), () => false)
  if (!found) {
    child.fail(spawnError('ENOENT', child.spawnfile, child.spawnargs.slice(1)))
    return
  }
  if (child.stopped) return
  child.attach(shellWorker({ ...start, cwd: directory, env }, startProgram), { dispose: async () => {} })
  // The shell takes its input as messages: it reads no pipe in shared memory.
  child.input.useMessages()
}
