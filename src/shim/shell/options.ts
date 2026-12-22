// Where the engine's utility takes an option it does not have without a word, or answers another status than GNU's,
// the option is refused first and the status put right.

import type { ShellResult } from './engine.js'
import { refused } from './subcommand.js'

/** What a utility answers for an option it does not have, where that is not 1. */
const STATUS: Readonly<Record<string, number>> = { ls: 2, grep: 2, fgrep: 2, egrep: 2, sort: 2, diff: 2, env: 125, timeout: 125, printenv: 2, hostname: 255, tar: 64 }

/** The short options, then the long ones, of the utilities whose engine reads past what it does not know. */
const TAKEN: Readonly<Record<string, readonly [string, ...string[]]>> = {
  chmod: ['Rv', '--recursive', '--verbose'],
  basename: ['as:', '--multiple', '--suffix'],
  dirname: [''],
  printenv: [''],
  clear: [''],
  sleep: [''],
  seq: ['s:w', '--separator', '--equal-width'],
  tac: [''],
  hostname: [''],
  whoami: [''],
  od: ['cA:t:N:', '--address-radix', '--format', '--read-bytes']
}

/** The first option `name` does not have, spelled as it was given. */
function unknownOption (name: string, args: readonly string[], [short, ...long]: readonly [string, ...string[]]): string | undefined {
  for (let at = 0; at < args.length; at++) {
    const arg = args[at] as string
    if (arg === '--') return undefined
    // A negative number, and a mode such as `chmod -w`, are operands.
    if (name === 'seq' && /^-\.?\d/.test(arg)) continue
    if (name === 'chmod' && /^-[rwxXst,+=ugoa-]*[rwxXst][rwxXst,+=ugoa-]*$/.test(arg)) continue
    if (arg.length < 2 || !arg.startsWith('-')) continue
    if (arg.startsWith('--')) {
      const [option = ''] = arg.split('=')
      if (option !== '--help' && !long.includes(option)) return arg
      continue
    }
    for (let flag = 1; flag < arg.length; flag++) {
      const found = short.indexOf(arg[flag] as string)
      if (found === -1 || arg[flag] === ':') return arg[flag] as string
      if (short[found + 1] === ':') {
        if (flag === arg.length - 1) at++
        break
      }
    }
  }
  return undefined
}

const illegal = (spelled: string, name: string, option: string): ShellResult =>
  ({ stdout: '', stderr: `${spelled}: 1: ${name}: Illegal option ${option.startsWith('--') ? '--' : option.slice(0, 2)}\n`, exitCode: 2 })

/** The refusal of `args`, or undefined where the utility may run. */
export function refusal (name: string, args: readonly string[], spelled: string): ShellResult | undefined {
  // `printf` and `pwd` are builtins of the shell, which says it in its own words.
  if (name === 'printf') {
    const first = args[0]
    return first !== undefined && first.length > 1 && first.startsWith('-') && first !== '--' && !(first === '-v' && spelled.endsWith('bash')) ? illegal(spelled, name, first) : undefined
  }
  if (name === 'pwd') {
    const bad = args.find((arg) => arg.length > 1 && arg.startsWith('-') && !/^-[LP]+$/.test(arg) && arg !== '--')
    return bad === undefined ? undefined : illegal(spelled, name, bad)
  }
  const taken = TAKEN[name]
  const bad = taken === undefined ? undefined : unknownOption(name, args, taken)
  return bad === undefined ? undefined : refused(name, bad, STATUS[name] ?? 1)
}

/** The engine's own refusal, with GNU's status and its line on where to look. */
export function statusOf (name: string, result: ShellResult): ShellResult {
  const found = /^([\w-]+): (?:invalid option|unrecognized option)[^\n]*\n$/.exec(result.stderr)
  if (found === null) return result
  return { ...result, stderr: `${result.stderr}Try '${found[1] as string} --help' for more information.\n`, exitCode: STATUS[name] ?? result.exitCode }
}
