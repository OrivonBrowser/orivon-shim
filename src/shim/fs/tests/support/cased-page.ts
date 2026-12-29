// The shim's `fs` in a realm of its own, over a disk that takes two names for one (../../../tests/support/folding-disk.ts).

import type * as node from 'node:fs'
import { vi } from 'vitest'
import type { Disk, FoldingDisk } from '../../../tests/support/folding-disk.js'

export type Fs = typeof node
export const PLATFORM: Record<Disk, string> = { windows: 'Win32', macos: 'MacIntel', linux: 'Linux x86_64' }

export async function realm (kind: Disk, on: FoldingDisk, page = false): Promise<Fs> {
  vi.resetModules()
  vi.stubGlobal('navigator', { platform: PLATFORM[kind], locks: navigator.locks })
  // A page's blocking channel opens no file and carries 2 MiB at the most.
  const { open: _none, writeFile, ...rest } = on.sync
  const small = (path: string, data: Uint8Array): void => {
    if (data.length > 2 * 1024 * 1024) throw Object.assign(new Error('too large for one call'), { name: 'OrivonError', code: 'limit' })
    writeFile!(path, data)
  }
  vi.stubGlobal('orivon', page ? { ...on.orivon, [Symbol.for('orivon.synchronous')]: { fs: { ...rest, writeFile: small } } } : on.orivon)
  return await import('../../fs.js') as unknown as Fs
}

/** What `run` answers, or the code it fails with. */
export const said = async (run: () => unknown): Promise<unknown> => {
  try {
    const answer = await run()
    return answer === undefined ? 'done' : answer
  } catch (error) {
    return (error as { code?: unknown }).code ?? String(error)
  }
}
export const text = (fs: Fs, path: string): string => fs.readFileSync(path, 'utf8')
export const names = (fs: Fs, path: string): string[] => fs.readdirSync(path).sort()

export type Calls = Record<string, (...args: any[]) => any>
const CLOCK = Symbol.for('orivon.nameClock')
const here = globalThis as unknown as Record<symbol, unknown>
export const forgetClock = (): void => { delete here[CLOCK] }

/** The two realms' `fs` over `on`: the page's, which counts, and a Worker's, whose calls the page makes. */
export async function realms (kind: Disk, on: FoldingDisk, blocking: boolean): Promise<[Calls, Calls]> {
  vi.stubGlobal('navigator', { platform: PLATFORM[kind], locks: navigator.locks })
  const raw = (blocking ? on.sync : on.orivon.fs) as unknown as Calls
  vi.resetModules()
  delete here[CLOCK]
  const page = await import('../../disk-names.js')
  const counting = await import('../../../worker/name-clock.js')
  const first = page.diskNames({ ...raw }, { blocking })
  if (kind === 'linux') return [first, first]
  const clock = counting.nameClock()
  let served = ''
  delete here[CLOCK]
  vi.resetModules()
  const theirs = await import('../../../worker/name-clock.js')
  theirs.nameClockOver((id, cells) => { served = id; clock.hold(id, cells) })
  const counted = Object.fromEntries(Object.entries(raw).map(([name, call]) => [name, (...args: unknown[]) => {
    const done = (answer: unknown): unknown => { clock.changed(counting.pathsChanged(name, args), served); return answer }
    const answer = call(...args) as unknown
    return answer instanceof Promise ? answer.then(done) : done(answer)
  }]))
  const worker = await import('../../disk-names.js')
  return [first, worker.diskNames(counted, { blocking })]
}
