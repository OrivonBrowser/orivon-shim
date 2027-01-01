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
import { localFunctions } from '../../wasix/guest/local/index.js'
import type { Guest } from '../../wasix/guest/types.js'
import { callTable } from '../../wasix/kernel/calls/index.js'
import { DEFAULT_BUFFER } from '../../wasix/kernel/sockets/options.js'
import { LIMITS, SIGNAL_GRACE_MS } from '../../wasix/kernel/limits.js'
import { CAPACITY } from '../../wasix/kernel/waiting/conduit.js'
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

/** What a guest answers itself: its parts are asked for their names only, so a stand-in for the thread is enough. */
function localNames (): string[] {
  const anything: unknown = new Proxy(function () {}, { get: (_target, key) => key === Symbol.toPrimitive ? () => 0 : anything, apply: () => anything, construct: () => anything as object })
  return [...localFunctions(anything as Guest).keys()]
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

  it('says what is lost, and whether it can be built, on every row that is a limit', () => {
    for (const { level, members, limit, fix } of rows) {
      const where = members.join(', ')
      if (level === 'partial' || level === 'unsupported') {
        expect(limit, where).toBeTruthy()
        expect(['can', 'core', 'browser', 'rule', 'unknown'], where).toContain(fix)
      }
      expect(limit === undefined, where).toBe(fix === undefined)
      if (limit !== undefined) {
        expect(level === 'full' || level === 'different', where).toBe(false)
        expect(isAscii(limit), where).toBe(true)
      }
    }
  })

  it('is served as orivon-shim/wasi/support.json', () => {
    expect(createRequire(import.meta.url).resolve('orivon-shim/wasi/support.json')).toBe(FILE)
  })

  it('says nothing is absent, for the host answers every function: the kernel, or the guest without it', () => {
    const answered = [...callTable().keys(), ...localNames()]
    expect(listed.filter((name) => !answered.includes(name))).toEqual([])
    expect(membersOf((row) => row.absent)).toEqual([])
  })

  it('states the numbers the host keeps to', () => {
    const note = (name: string): string => rowOf(name).note
    expect(note('proc_spawn3')).toContain(`may be ${LIMITS.processes} at once`)
    expect(note('thread-spawn')).toContain(`may have ${LIMITS.threads} threads at once`)
    expect(note('proc_signal')).toContain(`within ${SIGNAL_GRACE_MS / 1000} seconds`)
    expect(note('fd_pipe')).toContain(`holds ${CAPACITY / 1024} KiB`)
    expect(note('fd_pipe')).toContain(`share ${LIMITS.familyBufferBytes / 2 ** 20} MiB`)
    expect(note('sock_pair')).toContain(`holds ${DEFAULT_BUFFER / 1024} KiB`)
  })
})

describe('what the rows say, asked of the host', () => {
  it('a program the preview 1 host runs has no sockets: each call answers ENOTSOCK', async () => {
    const hh = await harness()
    const { fd } = await open(hh, 'a')
    expect(await hh.call('sock_accept', fd, 0, OUT)).toBe(Errno.NOTSOCK)
    expect(await hh.call('sock_recv', fd, 0, 0, 0, OUT, OUT)).toBe(Errno.NOTSOCK)
    expect(await hh.call('sock_send', fd, 0, 0, 0, OUT)).toBe(Errno.NOTSOCK)
    expect(await hh.call('sock_shutdown', fd, 0)).toBe(Errno.NOTSOCK)
  })

  it('path_link gives a file a second name', async () => {
    const hh = await harness()
    await open(hh, 'a')
    const length = hh.put(PATH, 'a')
    const other = hh.put(PATH + 32, 'b')
    expect(await hh.call('path_link', ROOT, 0, PATH, length, ROOT, PATH + 32, other)).toBe(Errno.SUCCESS)
    expect(await hh.call('path_filestat_get', ROOT, 0, PATH + 32, other, OUT)).toBe(Errno.SUCCESS)
    expect(hh.u64(OUT + 24)).toBe(2n)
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
