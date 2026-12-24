// The files of `/proc` about the computer as a whole.
import { PAGE } from './facts.js'

import { cpuMsOf } from '../../../jobs/usage.js'
import type { KernelProcess } from '../../../process.js'
import { memoryUsed, machineOf, running, uptimeSeconds, bootTime, type Machine } from '../machine.js'
import { file, lines, text, type MadeNode } from '../node.js'

const KB = 1024

interface Release { readonly sysname: string, readonly release: string, readonly version: string, readonly machine: string }
export const UNAME: Release = { sysname: 'Linux', release: '6.8.0-orivon', version: '#1 SMP PREEMPT_DYNAMIC Orivon', machine: 'wasm32' }

export function cpuinfo (machine: Machine): string {
  return Array.from({ length: machine.processors }, (_, i) => lines([
    `processor\t: ${i}`, 'vendor_id\t: WebAssembly', 'cpu family\t: 6', 'model\t\t: 0', 'model name\t: WebAssembly virtual processor', 'stepping\t: 0',
    'cpu MHz\t\t: 1000.000', 'cache size\t: 1024 KB', 'physical id\t: 0', `siblings\t: ${machine.processors}`, `core id\t\t: ${i}`, `cpu cores\t: ${machine.processors}`,
    `apicid\t\t: ${i}`, 'fpu\t\t: yes', 'wp\t\t: yes', 'flags\t\t: fpu', 'bogomips\t: 2000.00', 'clflush size\t: 64', 'cache_alignment\t: 64', 'address sizes\t: 32 bits physical, 32 bits virtual', 'power management:'
  ]) + '\n').join('')
}

export function memoryFigures (machine: Machine, used: number): { total: number, free: number, available: number } {
  const total = machine.memory
  const free = Math.max(0, total - used)
  return { total, free, available: free }
}

function meminfo (machine: Machine, used: number): string {
  const { total, free } = memoryFigures(machine, used)
  const row = (name: string, bytes: number): string => `${`${name}:`.padEnd(16)}${String(Math.floor(bytes / KB)).padStart(8)} kB`
  return lines([
    row('MemTotal', total), row('MemFree', free), row('MemAvailable', free), row('Buffers', 0), row('Cached', 0), row('SwapCached', 0),
    row('Active', used), row('Inactive', 0), row('Active(anon)', used), row('Inactive(anon)', 0), row('Active(file)', 0), row('Inactive(file)', 0),
    row('Unevictable', 0), row('Mlocked', 0), row('SwapTotal', 0), row('SwapFree', 0), row('Dirty', 0), row('Writeback', 0), row('AnonPages', used),
    row('Mapped', 0), row('Shmem', 0), row('KReclaimable', 0), row('Slab', 0), row('SReclaimable', 0), row('SUnreclaim', 0), row('KernelStack', 0),
    row('PageTables', 0), row('CommitLimit', total), row('Committed_AS', used), row('VmallocTotal', 0), row('VmallocUsed', 0),
    'HugePages_Total:       0', 'HugePages_Free:        0', row('Hugepagesize', 2 * KB * KB)
  ])
}

export const loadLine = (kernel: Parameters<typeof running>[0]): string => {
  const { running: busy, threads, latest } = running(kernel)
  const load = busy.toFixed(2)
  return `${load} ${load} ${load} ${busy}/${threads} ${latest}\n`
}

/** A number that stays the same for one kernel, in the form of a UUID. */
const boot = new WeakMap<object, string>()

export function systemEntries (): Record<string, MadeNode> {
  return {
    cpuinfo: file((a) => cpuinfo(machineOf(a.kernel))),
    meminfo: file((a) => meminfo(machineOf(a.kernel), memoryUsed(a.kernel))),
    stat: file((a) => {
      const count = machineOf(a.kernel).processors
      let user = 0
      for (const process of a.kernel.processes.values()) user += cpuMsOf(process as KernelProcess)
      const ticks = Math.floor(user / 10)
      const idle = Math.max(0, Math.floor(uptimeSeconds() * 100) * count - ticks)
      const cpu = (name: string, u: number, i: number): string => `${name} ${u} 0 0 ${i} 0 0 0 0 0 0`
      const { running: busy, latest } = running(a.kernel)
      return lines([cpu('cpu ', ticks, idle),
        ...Array.from({ length: count }, (_, i) => cpu(`cpu${i}`, Math.floor(ticks / count), Math.floor(idle / count))),
        'intr 0', 'ctxt 0', `btime ${Math.floor(bootTime() / 1000)}`, `processes ${latest}`, `procs_running ${Math.max(1, busy)}`, 'procs_blocked 0', 'softirq 0'])
    }),
    uptime: file((a) => {
      const up = uptimeSeconds()
      return `${up.toFixed(2)} ${(up * machineOf(a.kernel).processors).toFixed(2)}\n`
    }),
    loadavg: file((a) => loadLine(a.kernel)),
    version: text(`${UNAME.sysname} version ${UNAME.release} (orivon) ${UNAME.version}\n`),
    cmdline: text('\n'),
    filesystems: text(lines(['nodev\tsysfs', 'nodev\tproc', 'nodev\tdevtmpfs', 'nodev\tdevpts', 'nodev\ttmpfs', '\text4'])),
    partitions: text('major minor  #blocks  name\n\n'),
    swaps: text('Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n'),
    devices: text(lines(['Character devices:', '  1 mem', '  5 /dev/tty', '  5 /dev/ptmx', '136 pts', '', 'Block devices:'])),
    interrupts: file((a) => `${' '.repeat(11)}${Array.from({ length: machineOf(a.kernel).processors }, (_, i) => `CPU${i}`.padStart(8)).join('   ')}\n`),
    modules: text(''),
    diskstats: text(''),
    vmstat: file((a) => {
      const { total, free } = memoryFigures(machineOf(a.kernel), memoryUsed(a.kernel))
      const pages = (bytes: number): number => Math.floor(bytes / PAGE)
      return lines([`nr_free_pages ${pages(free)}`, `nr_anon_pages ${pages(total - free)}`, `nr_active_anon ${pages(total - free)}`,
        ...['nr_inactive_anon', 'nr_dirty', 'nr_writeback', 'pgpgin', 'pgpgout', 'pswpin', 'pswpout', 'pgfault', 'pgmajfault'].map((name) => `${name} 0`)])
    }),
    // As for an ordinary user.
    slabinfo: { kind: 'file', secret: true, read: () => '' }
  }
}

export const kernelIdentity = (kernel: object): string => {
  let id = boot.get(kernel)
  if (id === undefined) boot.set(kernel, id = crypto.randomUUID())
  return id
}
