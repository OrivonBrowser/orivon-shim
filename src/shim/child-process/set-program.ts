// A command that names a program the page has set (../programs.ts), and its start in the page.

import { programSet, type SetProgram } from '../programs.js'
import type { ChildProcess } from './child.js'
import { startInPage } from './in-page.js'
import { nodeCommand } from './node-program.js'
import { environmentOf } from './spawn-options.js'
import type { ProgramRequest } from './program-request.js'

export interface SetCommand {
  readonly program: SetProgram
  /** The name it is started by. */
  readonly argv0: string
  readonly args: readonly string[]
  /** What `env` in front of it makes of the environment. */
  readonly env: (env: Readonly<Record<string, string>>) => Record<string, string>
}

/** The program that `command` with `args` starts, where the page has set one: by its name, its path, each path `node` has, or behind `env`. */
export function setCommand (command: string, args: readonly string[]): SetCommand | undefined {
  const node = programSet('node')
  const asNode = node === undefined ? undefined : nodeCommand(command, args)
  if (node !== undefined && asNode !== undefined) return { program: node, argv0: args === asNode.args ? command : 'node', ...asNode }
  const program = programSet(command)
  return program === undefined ? undefined : { program, argv0: command, args, env: (env) => ({ ...env }) }
}

export function startSet (child: ChildProcess, { program, argv0, args, env }: SetCommand, request: ProgramRequest): void {
  const { inPage } = program
  const { options } = request
  startInPage(child, inPage, {
    ...request,
    options: { ...options, inPage, env: { ...program.env, ...env(environmentOf(options.env)) } }
  }, undefined, [options.argv0 ?? argv0, ...args])
}
