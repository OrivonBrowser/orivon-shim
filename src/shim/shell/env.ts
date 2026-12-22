// GNU `env`: the environment changed for the one command, or printed.

import { resolve } from 'path/posix'
import fsp from '../fs/promises.js'
import type { ShellResult } from './engine.js'
import { refused, subcommand, type Executing } from './subcommand.js'

const failed = (stderr: string, exitCode = 125): ShellResult => ({ stdout: '', stderr, exitCode })

export async function env (args: readonly string[], context: Executing, environment: Record<string, string>): Promise<ShellResult> {
  let empty = false
  let zero = false
  let directory: string | undefined
  const unset: string[] = []
  const rest = [...args]
  while (rest.length > 0 && (rest[0] as string).startsWith('-')) {
    const arg = rest.shift() as string
    if (arg === '--') break
    if (arg === '-' || arg === '--ignore-environment') empty = true
    else if (arg === '--null') zero = true
    else if (arg.startsWith('--unset=')) unset.push(arg.slice(8))
    else if (arg.startsWith('--chdir=')) directory = arg.slice(8)
    else if (arg === '--unset' || arg === '--chdir') {
      const value = rest.shift()
      if (value === undefined) return failed(`env: option '${arg}' requires an argument\nTry 'env --help' for more information.\n`)
      if (arg === '--unset') unset.push(value)
      else directory = value
    } else if (arg.startsWith('--')) return refused('env', arg, 125)
    else {
      for (let at = 1; at < arg.length; at++) {
        const flag = arg[at] as string
        if (flag === 'i') empty = true
        else if (flag === '0') zero = true
        else if (flag === 'u' || flag === 'C') {
          const value = arg.slice(at + 1) || rest.shift()
          if (value === undefined) return failed(`env: option requires an argument -- '${flag}'\nTry 'env --help' for more information.\n`)
          if (flag === 'u') unset.push(value)
          else directory = value
          break
        } else return refused('env', flag, 125)
      }
    }
  }
  const variables = new Map(empty ? [] : Object.entries(environment))
  for (const name of unset) variables.delete(name)
  while (rest.length > 0 && (rest[0] as string).includes('=')) {
    const [name, ...value] = (rest.shift() as string).split('=')
    variables.set(name as string, value.join('='))
  }
  let cwd = context.cwd
  if (directory !== undefined) {
    if (rest.length === 0) return failed("env: must specify command with --chdir (-C)\nTry 'env --help' for more information.\n")
    cwd = resolve(cwd, directory)
    const found = await fsp.stat(cwd).then((stats) => (stats as { isDirectory: () => boolean }).isDirectory(), () => false)
    if (!found) return failed(`env: cannot change directory to '${directory}': No such file or directory\n`)
  }
  const name = rest[0]
  if (name === undefined) {
    const end = zero ? '\0' : '\n'
    return { stdout: [...variables].map(([key, value]) => `${key}=${value}${end}`).join(''), stderr: '', exitCode: 0 }
  }
  if (zero) return failed("env: cannot specify --null (-0) with command\nTry 'env --help' for more information.\n")
  const result = await subcommand({ ...context, cwd }, rest, Object.fromEntries(variables), context.stdin)
  if (result.exitCode === 127 && /not found\n$/.test(result.stderr)) return failed(`env: '${name}': No such file or directory\n`, 127)
  return result
}
