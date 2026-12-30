// `status`, `limits` and `maps` of a process, in Linux's own forms.

import { RLIMIT, UNLIMITED, type Limit } from '../../../jobs/attributes.js'
import type { KernelProcess } from '../../../process.js'
import type { Mapping } from '../../../shared/mappings.js'
import { lines } from '../node.js'
import { PAGE, type Facts } from './facts.js'

const STATES = { R: 'R (running)', S: 'S (sleeping)', T: 'T (stopped)', Z: 'Z (zombie)' } as const

const kb = (bytes: number): string => `${String(Math.floor(bytes / 1024)).padStart(8)} kB`

const mask = (bits: number): string => bits.toString(16).padStart(16, '0')

/** The processors it may run on, as the mask and the list Linux writes. */
export function processorMask (allowed: ReadonlySet<number> | undefined, count: number): { hex: string, list: string } {
  const numbers = [...allowed ?? Array.from({ length: count }, (_, i) => i)].sort((a, b) => a - b)
  let bits = 0n
  for (const number of numbers) bits |= 1n << BigInt(number)
  const list: string[] = []
  for (let i = 0; i < numbers.length; i++) {
    const first = numbers[i]!
    while (numbers[i + 1] === numbers[i]! + 1) i++
    list.push(numbers[i] === first ? `${first}` : `${first}-${numbers[i]!}`)
  }
  return { hex: bits.toString(16), list: list.join(',') }
}

export function statusText (process: KernelProcess, facts: Facts, processors: number): string {
  const { credentials: who, job, attributes } = process
  const cpus = processorMask(attributes.affinity, processors)
  const zero = '0000000000000000'
  return lines([
    `Name:\t${facts.comm}`,
    `Umask:\t${process.umask.toString(8).padStart(4, '0')}`,
    `State:\t${STATES[facts.state]}`,
    `Tgid:\t${facts.pid}`, 'Ngid:\t0', `Pid:\t${facts.tid}`, `PPid:\t${facts.ppid}`, 'TracerPid:\t0',
    `Uid:\t${who.uid}\t${who.euid}\t${who.suid}\t${who.euid}`,
    `Gid:\t${who.gid}\t${who.egid}\t${who.sgid}\t${who.egid}`,
    `FDSize:\t64`, `Groups:\t${who.groups.join(' ')}`,
    `NStgid:\t${facts.pid}`, `NSpid:\t${facts.tid}`, `NSpgid:\t${facts.pgrp}`, `NSsid:\t${facts.session}`,
    `VmPeak:\t${kb(facts.size)}`, `VmSize:\t${kb(facts.size)}`, `VmLck:\t${kb(0)}`, `VmPin:\t${kb(0)}`,
    `VmHWM:\t${kb(facts.size)}`, `VmRSS:\t${kb(facts.size)}`, `RssAnon:\t${kb(facts.size)}`, `RssFile:\t${kb(0)}`, `RssShmem:\t${kb(0)}`,
    `VmData:\t${kb(facts.size)}`, `VmStk:\t${kb(8 << 20)}`, `VmExe:\t${kb(process.program.bytes.length)}`, `VmLib:\t${kb(0)}`, `VmPTE:\t${kb(0)}`, `VmSwap:\t${kb(0)}`,
    'CoreDumping:\t0', 'THP_enabled:\t0',
    `Threads:\t${facts.threads}`,
    'SigQ:\t0/1024', `SigPnd:\t${zero}`, `ShdPnd:\t${zero}`,
    `SigBlk:\t${mask(job.signals.blocked)}`, `SigIgn:\t${mask(job.signals.ignored)}`, `SigCgt:\t${mask(job.signals.handled)}`,
    `CapInh:\t${zero}`, `CapPrm:\t${zero}`, `CapEff:\t${zero}`, `CapBnd:\t000001ffffffffff`, `CapAmb:\t${zero}`,
    `NoNewPrivs:\t${attributes.noNewPrivileges}`, 'Seccomp:\t0', 'Seccomp_filters:\t0',
    `Cpus_allowed:\t${cpus.hex}`, `Cpus_allowed_list:\t${cpus.list}`, 'Mems_allowed:\t1', 'Mems_allowed_list:\t0',
    'voluntary_ctxt_switches:\t0', 'nonvoluntary_ctxt_switches:\t0'
  ])
}

const LIMIT_NAMES: ReadonlyArray<readonly [string, string]> = [
  ['Max cpu time', 'seconds'], ['Max file size', 'bytes'], ['Max data size', 'bytes'], ['Max stack size', 'bytes'],
  ['Max core file size', 'bytes'], ['Max resident set', 'bytes'], ['Max processes', 'processes'], ['Max open files', 'files'],
  ['Max locked memory', 'bytes'], ['Max address space', 'bytes'], ['Max file locks', 'locks'], ['Max pending signals', 'signals'],
  ['Max msgqueue size', 'bytes'], ['Max nice priority', ''], ['Max realtime priority', ''], ['Max realtime timeout', 'us']
]

export function limitsText (limits: readonly Limit[]): string {
  const value = (of: bigint): string => of === UNLIMITED ? 'unlimited' : String(of)
  const row = (name: string, soft: string, hard: string, units: string): string => `${name.padEnd(25)} ${soft.padEnd(20)} ${hard.padEnd(20)} ${units.padEnd(10)}`
  return lines([row('Limit', 'Soft Limit', 'Hard Limit', 'Units'),
    ...LIMIT_NAMES.slice(0, RLIMIT.COUNT).map(([name, units], i) => row(name, value(limits[i]!.soft), value(limits[i]!.hard), units))])
}

/** The stack is taken to be the 8 MiB above the program's first page, and the rest of the memory its heap. */
export function mapsText (program: string, size: number, mapped: readonly Mapping[] = []): string {
  const hex = (value: number): string => value.toString(16).padStart(8, '0')
  const stackEnd = Math.min(PAGE + (8 << 20), size)
  const row = (from: number, to: number, perms: string, name: string, offset = 0, inode = 0): string =>
    `${hex(from)}-${hex(to)} ${perms} ${hex(offset)} 00:00 ${inode}`.padEnd(73) + name
  const shared = (m: Mapping): string => {
    const prot = m.prot ?? 3
    const perms = `${(prot & 1) !== 0 ? 'r' : '-'}${(prot & 2) !== 0 ? 'w' : '-'}${(prot & 4) !== 0 ? 'x' : '-'}s`
    const { region } = m
    return row(m.address, m.address + m.length, perms, region.label ?? '', region.inode === undefined ? 0 : m.address - region.address, region.inode)
  }
  return lines([
    row(0, Math.min(PAGE, size), 'r-xp', program),
    ...(stackEnd > PAGE ? [row(PAGE, stackEnd, 'rw-p', '[stack]')] : []),
    ...(size > stackEnd ? [row(stackEnd, size, 'rw-p', '[heap]')] : []),
    ...[...mapped].sort((a, b) => a.address - b.address).map(shared)
  ])
}

/** `/proc/<pid>/smaps`: each line of `maps` with its sizes, every page of it the program's own, in the rows a Linux 6 writes. */
export function smapsText (maps: string): string {
  return maps.split('\n').filter((line) => line !== '').map((line) => {
    const [range, perms] = line.split(' ') as [string, string]
    const [from, to] = range.split('-').map((each) => Number.parseInt(each, 16))
    const kb = Math.floor((to! - from!) / 1024)
    const row = (name: string, value: number): string => `${`${name}:`.padEnd(16)}${String(value).padStart(8)} kB`
    const none = (...names: string[]): string[] => names.map((name) => row(name, 0))
    const flags = [perms[0] === 'r' ? 'rd ' : '', perms[1] === 'w' ? 'wr ' : '', perms[2] === 'x' ? 'ex ' : '', perms[3] === 's' ? 'sh ' : '', 'mr mw me ', perms[3] === 's' ? 'ms ' : 'ac '].join('')
    return lines([line, row('Size', kb), row('KernelPageSize', PAGE / 1024), row('MMUPageSize', PAGE / 1024), row('Rss', kb), row('Pss', kb), row('Pss_Dirty', kb),
      ...none('Shared_Clean', 'Shared_Dirty', 'Private_Clean'), row('Private_Dirty', kb), row('Referenced', kb), row('Anonymous', kb),
      ...none('KSM', 'LazyFree', 'AnonHugePages', 'ShmemPmdMapped', 'FilePmdMapped', 'Shared_Hugetlb', 'Private_Hugetlb', 'Swap', 'SwapPss', 'Locked'),
      `${'THPeligible:'.padEnd(16)}${'0'.padStart(8)}`, `VmFlags: ${flags}`])
  }).join('')
}
