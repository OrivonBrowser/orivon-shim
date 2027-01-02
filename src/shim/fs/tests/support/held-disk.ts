// The shim's `fs` over a real folder, where the disk refuses a call on a file as Windows does while somebody has it open, in the words the browser says it with.

import { join } from 'node:path'
import { vi } from 'vitest'
import { SYNCHRONOUS } from '../../../worker/sync-channel.js'
import { loadShim, type Fs } from './shim-on-disk.js'

type Member = (...args: unknown[]) => unknown
type Files = Record<string, Member>

/** A realm of a site, a page's or a Worker's with their calls that block. */
export async function start (twin: 'page' | 'worker' | undefined, platform = 'Win32') {
  vi.stubGlobal('navigator', { platform })
  const { fs, disk } = await loadShim(twin)
  let left = { member: '', of: '', times: 0 }
  let refusals = 0
  const { orivon } = globalThis as unknown as { orivon: { fs: Files, [SYNCHRONOUS]?: { fs: Files } } }
  for (const files of [orivon.fs, orivon[SYNCHRONOUS]?.fs]) {
    for (const [name, member] of Object.entries(files ?? {})) {
      if (typeof member !== 'function') continue
      const run: Member = (...args) => {
        if (name === left.member && args.some((arg) => typeof arg === 'string' && arg.startsWith(left.of)) && left.times > 0) {
          left.times--
          refusals++
          throw Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'denied' })
        }
        return member(...args)
      }
      ;(files as Files)[name] = files === orivon.fs ? async (...args) => await run(...args) : run
    }
  }
  return {
    fs,
    at: (path: string) => join(disk.root, path),
    refuse: (member: string, of: string, times: number) => { left = { member, of, times }; refusals = 0 },
    refused: () => refusals,
    /** Another realm of the site, which has read nothing yet. */
    another: async (): Promise<Fs> => { vi.resetModules(); return await import('../../fs.js') }
  }
}
