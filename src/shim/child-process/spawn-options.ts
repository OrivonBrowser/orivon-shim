// The options of a start, checked and carried out, for every way a child starts here.

import { invalidOption } from '../arg-errors.js'
import { abortError } from '../node-errors.js'
import { queueFromEventLoop } from '../uncaught.js'
import { USER } from '../user.js'
import type { ChildProcess } from './child.js'
import { leadsGroup } from './pids.js'
import type { SpawnOptions } from './spawn.js'

/** Node's `uid` and `gid`: the program's own user is one a child may run as, any other is refused at the call, `EPERM`, as Linux refuses it to an ordinary user. */
export function checkUser (options: SpawnOptions): void {
  const own = (globalThis as { process?: { getuid?: () => number, getgid?: () => number } }).process
  for (const [name, mine] of [['uid', own?.getuid?.() ?? USER.uid], ['gid', own?.getgid?.() ?? USER.gid]] as const) {
    const value: unknown = options[name]
    if (value === undefined || value === null) continue
    if (typeof value !== 'number' || !Number.isInteger(value) || value < -(2 ** 31) || value >= 2 ** 31) {
      throw invalidOption(name, 'int32', value)
    }
    if (value !== mine) throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM', errno: -1, syscall: 'spawn' })
  }
}

/** `terminal`, checked: two positive whole numbers. */
export function terminalOption (terminal: SpawnOptions['terminal']): { columns: number, rows: number } | undefined {
  if (terminal === undefined) return undefined
  for (const name of ['columns', 'rows'] as const) {
    if (!Number.isInteger(terminal?.[name]) || terminal[name] <= 0) throw invalidOption(`terminal.${name}`, 'a positive integer', terminal?.[name])
  }
  return { columns: terminal.columns, rows: terminal.rows }
}

/** `programs`, checked: a path from the site's origin. */
export function programsOption (programs: unknown): string | undefined {
  if (programs === undefined) return undefined
  if (typeof programs !== 'string' || !programs.startsWith('/') || programs.startsWith('//')) throw invalidOption('programs', 'a path from the site\'s origin, such as /assets/programs/', programs)
  return programs.endsWith('/') ? programs : `${programs}/`
}

/** The environment a child gets: `env` as given, or the page's process.env. */
export function environmentOf (env: SpawnOptions['env']): Record<string, string> {
  // Through a local, never one optional chain from `globalThis`: a bundler's define of it drops the `?.` (util-debuglog.ts).
  const page = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
  const source = env ?? page?.env ?? {}
  // Every enumerable name, inherited ones too, as Node's `for ... in` reads it.
  const names: string[] = []
  for (const key in source) names.push(key)
  return Object.fromEntries(names.flatMap((key) => source[key] === undefined ? [] : [[key, String(source[key])]]))
}

/** `signal` and `timeout`, which end a child the same way `kill()` does. */
export function applyLifetime (child: ChildProcess, options: SpawnOptions): void {
  if (options.detached === true) leadsGroup(child)
  const killSignal = options.killSignal ?? 'SIGTERM'
  if (options.signal !== undefined) {
    // Node tells of the spawn a turn after the call: an abort that comes later than that is heard after it, however long the
    // program takes to be found here.
    let late = false
    queueFromEventLoop(() => { late = true })
    const abort = (): void => {
      if (!child.kill(killSignal)) return
      const tell = (): void => { child.emit('error', abortError(options.signal?.reason)) }
      if (late && !child.started) child.once('spawn', tell)
      else tell()
    }
    if (options.signal.aborted) queueFromEventLoop(abort)
    else {
      options.signal.addEventListener('abort', abort, { once: true })
      // 'close' follows every end, a start that failed too: the signal may outlive many children.
      child.once('close', () => options.signal?.removeEventListener('abort', abort))
    }
  }
  if (options.timeout !== undefined && options.timeout > 0) {
    const timer = setTimeout(() => child.kill(killSignal), options.timeout)
    child.once('exit', () => clearTimeout(timer))
  }
}
