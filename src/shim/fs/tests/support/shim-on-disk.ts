// The shim's `fs` over a fresh real folder (tests/support/real-disk-fs.ts), so what a call does is read back off the
// disk, and Node's own `fs` can be asked the same question beside it. `twin` adds the synchronous channel: a Worker's
// (with `open`) or the page's (without).

import { sep } from 'node:path'
import { vi } from 'vitest'
import type { Orivon } from '../../../../contracts/capability-api.js'
import { asLinuxErrno } from '../../../tests/support/linux-errno.js'
import { createRealDiskFs, type RealDiskFs } from '../../../tests/support/real-disk-fs.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

export type Fs = typeof import('../../fs.js')
export type Coded = Error & { code?: string, errno?: number, syscall?: string, path?: string, dest?: string }

let current: RealDiskFs | undefined

export interface ShimOnDisk {
  readonly fs: Fs
  readonly disk: RealDiskFs
  /** Every orivon.fs call the shim made, as `member path`. */
  readonly calls: string[]
}

export async function loadShim (twin?: 'worker' | 'page'): Promise<ShimOnDisk> {
  const made = await createRealDiskFs()
  current = made
  const calls: string[] = []
  const fs = Object.fromEntries(Object.entries(made.orivon.fs).map(([name, member]) => [
    name,
    typeof member === 'function'
      ? (...args: unknown[]) => { calls.push(`${name} ${String(args[0])}`); return (member as (...a: unknown[]) => unknown)(...args) }
      : member
  ]))
  const { open: _open, ...pageTwin } = made.syncFs
  const channel = twin === undefined ? {} : { [SYNCHRONOUS]: { fs: twin === 'worker' ? made.syncFs : pageTwin } }
  ;(globalThis as GlobalWithOrivon).orivon = { ...made.orivon, fs, ...channel } as unknown as Orivon
  return { fs: await import('../../fs.js'), disk: made, calls }
}

/** For `afterEach`: the shim forgotten, its folder removed. */
export async function unloadShim (): Promise<void> {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await current?.cleanup()
  current = undefined
}

/** What a callback call answered, as the arguments its callback was given. */
export async function answerOf (run: (callback: (...args: unknown[]) => void) => void): Promise<unknown[]> {
  return await new Promise((resolve) => { run((...args) => { resolve(args) }) })
}

/** What a synchronous call threw, or `undefined`. */
export function thrownBy (run: () => unknown): Coded | undefined {
  try {
    run()
  } catch (error) {
    return error as Coded
  }
  return undefined
}

/** What a promise rejected with, or `undefined`. */
export async function rejectionOf (run: () => Promise<unknown>): Promise<Coded | undefined> {
  try {
    await run()
  } catch (error) {
    return error as Coded
  }
  return undefined
}

/**
 * An error as it is compared with Node's: constructor name, code, errno, syscall and message, with `root` taken out of
 * every path, joined by `/` or by the host's separator, and the host's separator in what is left read as `/`, the
 * separator of the shim's paths. The errno is the number Node on Linux gives the code: the shim answers as Node on
 * Linux, and Node on another host numbers a code by its system (tests/support/linux-errno.ts).
 */
export function shapeOf (error: Coded | undefined, root = ''): unknown {
  if (error === undefined) return undefined
  const text = (value: string | undefined): string | undefined => {
    if (value === undefined || root === '') return value
    const inside = value.replaceAll(`${root}/`, '').replaceAll(`${root}${sep}`, '')
    return sep === '/' ? inside : inside.replaceAll(sep, '/')
  }
  return { name: error.constructor.name, code: error.code, errno: asLinuxErrno(error.code, error.errno), syscall: error.syscall, path: text(error.path), dest: text(error.dest), message: text(error.message) }
}
