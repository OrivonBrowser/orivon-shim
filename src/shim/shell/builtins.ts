// `echo` as dash has it, and `nohup` and `nice`, which the engine lacks.

import type { ShellResult } from './engine.js'
import { subcommand, type Executing } from './subcommand.js'

const ESCAPES: Readonly<Record<string, string>> = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\' }

/** dash's `echo`: `-n` is its one option, and it reads escapes in what it writes. */
export function dashEcho (args: readonly string[]): ShellResult {
  const newline = args[0] !== '-n'
  let ended = false
  const text = (newline ? args : args.slice(1)).join(' ').replace(/\\(0[0-7]{0,3}|[abcfnrtv\\])/g, (all, code: string) => {
    if (code === 'c') { ended = true; return '\0c' }
    return code.startsWith('0') ? String.fromCharCode(parseInt(code, 8)) : ESCAPES[code] ?? all
  })
  return { stdout: ended ? text.slice(0, text.indexOf('\0c')) : `${text}${newline ? '\n' : ''}`, stderr: '', exitCode: 0 }
}

/** There are no hang-ups and no priorities here: the command runs as it is. */
export async function nohup (args: readonly string[], context: Executing, environment: Record<string, string>): Promise<ShellResult> {
  const words = args[0] === '--' ? args.slice(1) : args
  if (words.length === 0) return { stdout: '', stderr: "nohup: missing operand\nTry 'nohup --help' for more information.\n", exitCode: 125 }
  return await subcommand(context, words, environment, context.stdin)
}

export async function nice (args: readonly string[], context: Executing, environment: Record<string, string>): Promise<ShellResult> {
  let words = [...args]
  if (words[0] === '-n' || words[0] === '--adjustment') words = words.slice(2)
  else if (/^(-n.|--adjustment=|--?\d)/.test(words[0] ?? '')) words = words.slice(1)
  if (words[0] === '--') words = words.slice(1)
  return words.length === 0 ? { stdout: '0\n', stderr: '', exitCode: 0 } : await subcommand(context, words, environment, context.stdin)
}
