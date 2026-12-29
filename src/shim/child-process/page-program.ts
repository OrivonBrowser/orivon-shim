// `spawn` of a program the page has set (../programs.ts), for a page that starts those and nothing else: its bundle holds
// no shell, no `fork` and no Worker for JavaScript, which `child_process` brings and which are nine tenths of it.

import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { programSet } from '../programs.js'
import { ChildProcess } from './child.js'
import { childDirectory } from './directory.js'
import { startInPage } from './in-page.js'
import { applyLifetime, checkUser, environmentOf, programsOption, terminalOption } from './spawn-options.js'
import type { SpawnOptions } from './spawn.js'
import { readStdio } from './stdio.js'
import { argsAndOptions, checkArgumentSize, validateArguments, validateCommand, validateSpawnOptions } from './validate.js'

/** `child_process.spawn` for a name `setProgram` was called with: the same options but `shell` and `inPage`, and the same child. */
export function startProgram (name: string, argsOrOptions?: readonly string[] | SpawnOptions, maybeOptions?: SpawnOptions): ChildProcess {
  validateCommand(name)
  const { args, options } = argsAndOptions<SpawnOptions>(argsOrOptions, maybeOptions)
  validateArguments(args)
  validateSpawnOptions(options)
  checkUser(options)
  const program = programSet(name)
  if (program === undefined) throw codedError(Error, 'ERR_INVALID_STATE', `Invalid state: ${name} is no program of this page: call setProgram with that name first`)
  const terminal = terminalOption(options.terminal)
  const programs = programsOption(options.programs)
  const cwd = childDirectory(options.cwd)
  const stdio = readStdio(options.stdio)
  const spawnargs = [options.argv0 ?? name, ...args]
  const env = { ...program.env, ...environmentOf(options.env) }
  checkArgumentSize(spawnargs, env)
  const child = new ChildProcess({ spawnfile: name, spawnargs, stdio: stdio.modes, redirects: stdio.redirects, extra: stdio.extra, stdioLength: stdio.length, ipc: stdio.ipc, serialization: options.serialization ?? 'json' })
  if (stdio.refusal !== undefined) {
    child.fail(refuseShim('startProgram options.stdio', 'not-applicable', stdio.refusal))
    return child
  }
  applyLifetime(child, options)
  startInPage(child, program.inPage, {
    command: name, args, cwd, stdio, options: { ...options, ...(terminal === undefined ? {} : { terminal }), ...(programs === undefined ? {} : { programs }), inPage: program.inPage, env }
  }, options.shell)
  return child
}
