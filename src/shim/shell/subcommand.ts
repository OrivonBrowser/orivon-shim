// A command a utility runs (`env`, `xargs`): its words are never parsed again, and its environment is the one given,
// all of it exported, as a program started by another gets it.

import { Buffer } from 'buffer'
import type { CommandContext, ShellResult } from './engine.js'

/** What the engine hands a command for running another. */
export type Executing = CommandContext & {
  exec?: (script: string, options: object) => Promise<ShellResult>
}

/** Set in the environment of a command given none of `PWD`, which the engine adds to every shell. */
export const NO_PWD = '__orivon_nopwd'

export const quoted = (text: string): string => `'${text.replace(/'/g, "'\\''")}'`

/** The bytes of a result's standard output, as one character each. */
export function outputOf (result: ShellResult): string {
  return result.stdoutKind === 'bytes' || result.stdoutEncoding === 'binary' ? result.stdout : Buffer.from(result.stdout, 'utf8').toString('latin1')
}

export async function subcommand (context: Executing, words: readonly string[], env: Record<string, string>, stdin = ''): Promise<ShellResult> {
  const [name = '', ...args] = words
  const result = await (context.exec as NonNullable<Executing['exec']>)(quoted(name), {
    cwd: context.cwd, args, env: 'PWD' in env ? env : { ...env, [NO_PWD]: '1' }, newShell: true, stdin, stdinKind: 'bytes', signal: context.signal
  })
  return { stdout: outputOf(result), stderr: result.stderr, exitCode: result.exitCode, stdoutKind: 'bytes' }
}

/** A refusal in GNU's words, for an option a utility does not have. */
export function refused (name: string, option: string, status: number): ShellResult {
  const words = option.startsWith('--') ? `unrecognized option '${option}'` : `invalid option -- '${option.replace(/^-/, '')}'`
  return { stdout: '', stderr: `${name}: ${words}\nTry '${name} --help' for more information.\n`, exitCode: status }
}
