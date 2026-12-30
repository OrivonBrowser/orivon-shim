// The programs a page says it has: `setProgram('python', { url, sha256, files, archives, env })` once, and from then on `spawn`,
// `execFile`, `exec` and a script's first line that name `python` start the program the site serves, in the page, as
// `spawn` with `inPage` does. `node` is one such name: `fork` and `process.execPath` start it too. A name nobody has set is
// answered as if this file were not there.
//
// The table is the realm's, under a registered symbol: a page may hold the shim twice (a plugin's bundle and the app's).

import { invalidOption } from './arg-errors.js'
import { checkedBy, inPageOption, type InPageOption } from './child-process/in-page-option.js'
import { prepareInPage } from './child-process/in-page.js'
import { codedError } from './node-errors.js'

export { startProgram } from './child-process/page-program.js'
export type { InPageArchive, InPageArchived, InPageFile, SiteAddress } from './child-process/in-page-option.js'

/** What `inPage` takes, without the ports a page serves one start over. */
export interface ProgramOption extends Omit<InPageOption, 'sockets' | 'devices'> {
  readonly url: NonNullable<InPageOption['url']>
  /** Variables the program starts with, under the ones the caller of `spawn` gives. */
  readonly env?: Readonly<Record<string, string>>
}

export interface SetProgram {
  readonly name: string
  /** Where it is a file to itself: `/usr/bin/<name>` unless `path` said otherwise. */
  readonly path: string
  readonly inPage: InPageOption
  readonly env: Readonly<Record<string, string>>
}

const TABLE = Symbol.for('orivon.programs')
const table = (): Map<string, SetProgram> | undefined => (globalThis as unknown as Record<symbol, Map<string, SetProgram> | undefined>)[TABLE]

/**
 * From now on `name` is this program of the site's. Said again with the same bytes it takes the new files and environment;
 * with others it is refused, since a program of the first may be running and starting itself by that path.
 */
export function setProgram (name: string, option: ProgramOption): void {
  if (typeof name !== 'string' || !/^[^/\0\s]+$/.test(name) || name === '.' || name === '..') throw invalidOption('name', 'a program\'s name, with no folder', name)
  if (option === null || typeof option !== 'object') throw invalidOption('program', 'of type object', option)
  const { env = {}, ...given } = option
  if (given.url === undefined) throw invalidOption('program.url', 'a path of the site, from its root, or a list of them', undefined)
  for (const ports of ['sockets', 'devices']) if ((given as Record<string, unknown>)[ports] !== undefined) throw invalidOption(`program.${ports}`, 'left to the `inPage` of one spawn, since a port is given away once', undefined)
  if (env === null || typeof env !== 'object' || !Object.values(env).every((value) => typeof value === 'string')) throw invalidOption('program.env', 'an object of strings', env)
  const path = given.path ?? `/usr/bin/${name}`
  const inPage = inPageOption({ ...given, path }) as InPageOption
  const programs = table() ?? new Map<string, SetProgram>()
  for (const other of programs.values()) {
    if ((other.name === name || other.path === path) && checkedBy(other.inPage) !== checkedBy(inPage)) {
      throw codedError(Error, 'ERR_INVALID_STATE', `Invalid state: ${other.name} is another program in this page already, at ${other.path}`)
    }
  }
  programs.set(name, { name, path, inPage, env: { ...env } })
  ;(globalThis as unknown as Record<symbol, unknown>)[TABLE] = programs
  // What an app starts by `process.execPath`, or hands a program to start, is this one then.
  const { process } = globalThis as { process?: { execPath?: string } }
  if (name === 'node' && process !== undefined) process.execPath = path
}

/** The program `command` names, by its name or by the path it is at. */
export function programSet (command: string): SetProgram | undefined {
  const programs = table()
  if (programs === undefined) return undefined
  const named = programs.get(command)
  if (named !== undefined) return named
  for (const program of programs.values()) if (command === program.path || command === `/usr/bin/${program.name}`) return program
  return undefined
}

/**
 * Has the program `name` read, checked and compiled now, with the files it starts with, for a page that has something to do before it starts it. It
 * settles once a start would wait for none of that; one that comes before takes what is on its way. A failure is no more than told here: the start tries again.
 */
export async function prepareProgram (name: string): Promise<void> {
  const program = programSet(name)
  if (program === undefined) throw codedError(Error, 'ERR_INVALID_STATE', `Invalid state: ${name} is no program of this page: call setProgram with that name first`)
  await prepareInPage(name, program.inPage as InPageOption & Pick<ProgramOption, 'url'>)
}

export const programsSet = (): readonly SetProgram[] => [...table()?.values() ?? []]
