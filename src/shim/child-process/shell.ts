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

export type ShellStart = Omit<ShellRequest, 'cwd' | 'env'> & { readonly absent?: boolean }

const quote = (text: string): string => `'${text.replace(/'/g, "'\\''")}'`

/** What a shell's own argument list asks of it. */
export interface Invocation {
  /** The `set` words its options turn on. */
  readonly set: string
  readonly command: boolean
  /** The script or `-c`'s line, and what follows it. */
  readonly rest: readonly string[]
  /** `-s`: the input is the script, and `rest` are its arguments. */
  readonly input: boolean
  readonly error?: string
}

/** The long options that change nothing here: no start-up file is read, and no terminal is edited. */
const IDLE_LONG = new Set(['--login', '--noprofile', '--norc', '--noediting', '--posix', '--verbose', '--rcfile', '--init-file', '--debugger', '--restricted'])
const OPTION_NAMES = new Set(['allexport', 'errexit', 'errtrace', 'noclobber', 'noexec', 'noglob', 'nounset', 'pipefail', 'posix', 'verbose', 'xtrace', 'monitor', 'ignoreeof', 'interactive', 'vi', 'emacs', 'notify', 'braceexpand', 'hashall', 'physical', 'functrace', 'histexpand', 'keyword', 'onecmd', 'privileged', 'history', 'interactive-comments', 'nolog', 'stdin'])
/** The options of `set` the engine takes; the others change nothing a script run this way can see. */
const SET_LETTERS = /[euxfCa]/
const SET_NAMES = new Set(['allexport', 'errexit', 'noclobber', 'noglob', 'nounset', 'pipefail', 'xtrace'])

export function invocationOf (spelled: string, args: readonly string[]): Invocation {
  const bash = spelled.endsWith('bash')
  let index = 0
  let command = false
  let input = false
  let set = ''
  const stop = (error: string): Invocation => ({ set: '', command: false, rest: [], input: false, error })
  const refused = (option: string): Invocation => stop(bash ? `${spelled}: ${option}: invalid option` : `${spelled}: 0: Illegal option ${option.startsWith('--') ? '--' : option}`)
  while (index < args.length) {
    const word = args[index] as string
    if (word === '--' || word === '-') { index++; break }
    if (word.startsWith('--')) {
      if (!bash || !IDLE_LONG.has(word)) return refused(word)
      index += word === '--rcfile' || word === '--init-file' ? 2 : 1
      continue
    }
    if (word.length < 2 || (word[0] !== '-' && word[0] !== '+')) break
    index++
    const on = word[0] === '-'
    for (const flag of word.slice(1)) {
      if (flag === 'o' || (flag === 'O' && bash)) {
        const name = args[index++]
        if (flag === 'O') continue
        if (name === undefined || !OPTION_NAMES.has(name)) return refused(`${word[0]}o ${name ?? ''}`)
        if (SET_NAMES.has(name)) set += `set ${word[0]}o ${name}; `
      } else if (flag === 'c' && on) command = true
      else if (flag === 's' && on) input = true
      else if (SET_LETTERS.test(flag)) set += `set ${word[0]}${flag}; `
      else if (!(bash ? /[abhikmnptvBEHPTlr]/ : /[abhilmnvVIE]/).test(flag)) return refused(`-${flag}`)
    }
  }
  const rest = args.slice(index)
  if (command && rest.length === 0) return stop(bash ? `${spelled}: -c: option requires an argument` : `${spelled}: 0: -c requires an argument`)
  return { set, command, rest, input }
}

/** `sh [options] -c script [name args...]`, `sh file args...` and `sh` reading its input. */
function shellArguments (spelled: string, args: readonly string[]): ShellStart {
  const shell = spelled.endsWith('bash') ? 'bash' : 'sh'
  const { set, command, rest, error } = invocationOf(spelled, args)
  const base = { shell, spelled, line: 1, argv0: spelled } as const
  if (error !== undefined) return { ...base, script: `printf '%s\\n' ${quote(error)} >&2; exit 2` }
  if (command) {
    const [script = '', argv0, ...positional] = rest
    const given = positional.length === 0 ? '' : `set -- ${positional.map(quote).join(' ')}; `
    return { ...base, argv0: argv0 ?? spelled, script: `${set}${given}${script}` }
  }
  // A file or the input: the shell that runs it reads the options itself.
  return { ...base, script: [shell, ...args.map(quote)].join(' ') }
}

/** The shell start `spawn(command, args, options)` asks for by itself: `options.shell`, or a shell by name. */
export function shellStart (command: string, args: readonly string[], shell: boolean | string | undefined): ShellStart | undefined {
  if (shell !== undefined && shell !== false && shell !== '') {
    const spelled = typeof shell === 'string' ? shell : '/bin/sh'
    // Node joins the command and its arguments with spaces and hands the line to the shell, unquoted.
    const script = [command, ...args].join(' ')
    // A shell this computer does not have, or a program that is no shell, is not run as `sh`.
    const absent = SHELLS.test(spelled) ? {} : { absent: true }
    return { shell: spelled.endsWith('bash') ? 'bash' : 'sh', spelled, line: 1, argv0: spelled, script, ...absent }
  }
  return SHELLS.test(command) ? shellArguments(command, args) : undefined
}

/** A utility by name with its argument list: nothing of the list is parsed. */
export function utilityStart (command: string, args: readonly string[], argv0: string): ShellStart | undefined {
  const name = utilityNamed(command)
  return name === undefined ? undefined : { shell: 'sh', spelled: '/bin/sh', line: 1, argv0, script: name, argv: args }
}

/** Attaches the shell to `child`; a `cwd` that is no folder, or an absent shell, is the spawn failure Node reports. */
export async function startShell (child: ChildProcess, start: ShellStart, cwd: string | undefined, env: Record<string, string>, startProgram: ProgramStarter): Promise<void> {
  const process = (globalThis as { process?: { cwd?: () => string } }).process
  const current = process?.cwd?.()
  const base = current === VIRTUAL_ROOT || current?.startsWith(`${VIRTUAL_ROOT}/`) === true ? current : VIRTUAL_ROOT
  const directory = resolve(base, cwd ?? '.')
  const found = await fsp.stat(directory).then((stats) => (stats as { isDirectory: () => boolean }).isDirectory(), () => false)
  if (!found || start.absent === true) {
    child.fail(spawnError('ENOENT', child.spawnfile, child.spawnargs.slice(1)))
    return
  }
  if (child.stopped) return
  child.attach(shellWorker({ ...start, cwd: directory, env }, startProgram), { dispose: async () => {} })
  // The shell takes its input as messages: it reads no pipe in shared memory.
  child.input.useMessages()
}
