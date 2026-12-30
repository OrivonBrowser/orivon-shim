// Windows, for a test on Linux: no file takes the name of one that is open, whichever thread or process of the test has it
// open. Elsewhere nothing more is refused than the system refuses itself.

import { readFileSync, readdirSync, readlinkSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '../../../fs/tests/support/page-sync-agent.js'

/** This realm is told that the system is `platform`. */
export function saysPlatform (platform: string): void {
  Object.defineProperty(globalThis, 'navigator', { value: { platform }, configurable: true, writable: true })
}

const parentOf = (pid: string): string => {
  try { return /\) \S (\d+)/.exec(readFileSync(`/proc/${pid}/stat`, 'latin1'))?.[1] ?? '' } catch { return '' }
}

/** How often the file at `path` is open in this process, those it started and the one that started it. */
export function timesOpen (path: string): number {
  if (process.platform !== 'linux') return 0
  let count = 0
  const own = String(process.pid)
  const starter = String(process.ppid)
  for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    const parent = parentOf(pid)
    if (pid !== own && pid !== starter && parent !== own && parent !== starter) continue
    let fds: string[]
    try { fds = readdirSync(`/proc/${pid}/fd`) } catch { continue }
    for (const fd of fds) try { if (readlinkSync(`/proc/${pid}/fd/${fd}`) === path) count++ } catch { /* closed by now */ }
  }
  return count
}

/** Refuses the renames of `page` onto `name` while that is open anywhere; answers how many it refused. */
export function windowsNames (page: Page, root: string, name: string): { refused: number } {
  const told = { refused: 0 }
  const path = join(realpathSync(root), name)
  page.refuses = (call, from) => {
    if (call !== 'rename' || !from.startsWith(`${name}.orivon-shim-commit`) || timesOpen(path) === 0) return undefined
    told.refused++
    return 'EPERM'
  }
  return told
}
