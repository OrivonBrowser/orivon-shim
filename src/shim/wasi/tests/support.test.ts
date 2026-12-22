// The table of WASIX (../support.json) against the list of every function a WASIX program can import and against the
// host: a row says a function is there, works in part or refuses only if the host does.

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupportLevel, WasixSupportRow, WasixSupportTable } from '../../support-table.js'
import { Errno } from '../errno.js'
import { Clock, EventType, Rights } from '../preview1/flags.js'
import recorded from '../wasix-functions.json'
import { createHostHarness, type HostHarness } from './support/host-harness.js'

const FILE = fileURLToPath(new URL('../support.json', import.meta.url))
const table = JSON.parse(readFileSync(FILE, 'utf8')) as WasixSupportTable
const rows = table.groups.flatMap((group) => group.rows)
const listed = Object.values(recorded.functions).flat()

const LEVELS: readonly SupportLevel[] = ['full', 'partial', 'different', 'security', 'unsupported']
const isAscii = (value: string): boolean => /^[\x20-\x7e]*$/.test(value)

const membersOf = (wanted: (row: WasixSupportRow) => boolean): string[] => rows.filter(wanted).flatMap((row) => row.members).sort()
function rowOf (name: string): WasixSupportRow {
  const row = rows.find((each) => each.members.includes(name))
  if (row === undefined) throw new Error(`no row names ${name}`)
  return row
}

const STDIN = 0
const ROOT = 3
const PATH = 64
const OUT = 1024
const FD = 2048

let h: HostHarness | undefined

afterEach(async () => {
  await h?.cleanup()
  h = undefined
  vi.restoreAllMocks()
})

async function harness (): Promise<HostHarness> {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  h = await createHostHarness()
  return h
}

/** Opens `name` for reading and writing, made when it is not there; answers the errno and the descriptor. */
async function open (hh: HostHarness, name: string): Promise<{ errno: number, fd: number }> {
  const CREAT = 1
  const length = hh.put(PATH, name)
  const errno = await hh.call('path_open', ROOT, 0, PATH, length, CREAT, Rights.FD_READ | Rights.FD_WRITE, 0n, 0, FD)
  return { errno, fd: hh.u32(FD) }
}

describe('the table of WASIX', () => {
  it('has every function a WASIX program can import, each in one row, and no other', () => {
    expect(listed.length).toBe(140)
    expect(membersOf(() => true)).toEqual([...listed].sort())
  })

  it('has rows a reader and a build can print', () => {
    expect(table.schema).toBe(1)
    expect(Object.keys(recorded.functions)).toContain(table.wasix)
    for (const { level, members, note, report, absent } of rows) {
      const where = members.join(', ')
      expect(LEVELS, where).toContain(level)
      expect(isAscii(note) && isAscii(report), where).toBe(true)
      expect(report.length, where).toBeLessThanOrEqual(60)
      expect(report === '', where).toBe(level === 'full')
      if (level !== 'full') expect(note, where).not.toBe('')
      if (absent) expect(level, where).toBe('unsupported')
    }
  })

  it('is served as @orivon/shim/wasi/support.json', () => {
    expect(createRequire(import.meta.url).resolve('@orivon/shim/wasi/support.json')).toBe(FILE)
  })

  it('marks as absent exactly the functions the host does not have', async () => {
    const served = Object.keys((await harness()).host.functions).sort()
    expect(membersOf((row) => !row.absent)).toEqual(served)
  })
})

describe('what the rows say, asked of the host', () => {
  it('a refused function is there and answers the error its note names', async () => {
    const hh = await harness()
    const { fd } = await open(hh, 'a')
    const length = hh.put(PATH, 'a')
    const answers: Record<string, number> = {
      sock_accept: await hh.call('sock_accept', fd, 0, OUT),
      sock_recv: await hh.call('sock_recv', fd, 0, 0, 0, OUT, OUT),
      sock_send: await hh.call('sock_send', fd, 0, 0, 0, OUT),
      sock_shutdown: await hh.call('sock_shutdown', fd, 0),
      proc_raise: await hh.call('proc_raise', 15)
    }
    expect(Object.keys(answers).sort()).toEqual(membersOf((row) => row.level === 'unsupported' && !row.absent))
    for (const [name, errno] of Object.entries(answers)) {
      const named = /with `E([A-Z]+)`/.exec(rowOf(name).note)?.[1] as keyof typeof Errno
      expect(errno, name).toBe(Errno[named])
    }
  })

  it('path_link refuses as a volume with no hard links does', async () => {
    const hh = await harness()
    await open(hh, 'a')
    const length = hh.put(PATH, 'a')
    const other = hh.put(PATH + 32, 'b')
    expect(await hh.call('path_link', ROOT, 0, PATH, length, ROOT, PATH + 32, other)).toBe(Errno.PERM)
  })

  it('a program reads four clocks, whose resolution is 1 microsecond', async () => {
    const hh = await harness()
    for (const clock of [Clock.REALTIME, Clock.MONOTONIC, Clock.PROCESS_CPUTIME, Clock.THREAD_CPUTIME]) {
      expect(await hh.call('clock_time_get', clock, 0n, OUT)).toBe(Errno.SUCCESS)
      expect(await hh.call('clock_res_get', clock, OUT)).toBe(Errno.SUCCESS)
      expect(hh.u64(OUT)).toBe(1_000n)
    }
  })

  it('fd_allocate makes a file longer, and fd_advise changes nothing', async () => {
    const hh = await harness()
    const { fd } = await open(hh, 'a')
    expect(await hh.call('fd_allocate', fd, 0n, 10n)).toBe(Errno.SUCCESS)
    expect(await hh.call('fd_advise', fd, 0n, 10n, 4)).toBe(Errno.SUCCESS)
    expect(await hh.call('fd_filestat_get', fd, OUT)).toBe(Errno.SUCCESS)
    expect(hh.u64(OUT + 32)).toBe(10n)
  })
})
