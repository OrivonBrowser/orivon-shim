// `/sys`: the network cards, the processors, the one memory node and the control group, which limits nothing.

import { familyNet } from '../../sockets/family.js'
import { cards, type Card } from '../../sockets/netif.js'
import { machineOf } from './machine.js'
import { file, folder, text, type Asker, type MadeDirectory, type MadeNode } from './node.js'

const hex = (value: number, width: number): string => value.toString(16).padStart(width, '0')

const range = (count: number): string => count === 1 ? '0' : `0-${count - 1}`

function card (name: string): MadeNode {
  const one = (read: (found: Card) => string): MadeNode =>
    file(async (asker) => {
      const found = (await cards(familyNet(asker.kernel))).find((each) => each.name === name)
      return found === undefined ? '' : `${read(found)}\n`
    })
  const loopback = name === 'lo'
  return folder({
    address: text(loopback ? '00:00:00:00:00:00\n' : '02:00:00:00:00:01\n'),
    broadcast: text(loopback ? '00:00:00:00:00:00\n' : 'ff:ff:ff:ff:ff:ff\n'),
    addr_len: text('6\n'),
    carrier: text('1\n'),
    dormant: text('0\n'),
    duplex: text('full\n'),
    mtu: one((found) => String(found.mtu)),
    ifindex: one((found) => String(found.index)),
    iflink: one((found) => String(found.index)),
    flags: one((found) => `0x${hex(found.flags, 1)}`),
    type: one((found) => String(found.type)),
    operstate: text(loopback ? 'unknown\n' : 'up\n'),
    speed: text('1000\n'),
    tx_queue_len: text('1000\n'),
    statistics: folder(Object.fromEntries(['rx_bytes', 'rx_packets', 'rx_errors', 'rx_dropped', 'tx_bytes', 'tx_packets', 'tx_errors', 'tx_dropped', 'multicast', 'collisions']
      .map((each) => [each, text('0\n')])))
  })
}

const CACHES = [
  { level: 1, type: 'Data', size: '32K', ways: 8 },
  { level: 1, type: 'Instruction', size: '32K', ways: 8 },
  { level: 2, type: 'Unified', size: '1024K', ways: 16 }
] as const

/** A bit for each of the first `count` processors, as the `_map` and `cpus` files write it. */
const mask = (count: number): string => hex(count >= 32 ? 0xffffffff : (1 << count) - 1, 8)

function cpu (number: number, count: number): MadeNode {
  const one = hex(1 << number % 32, 8)
  const all = mask(count)
  return folder({
    online: text('1\n'),
    topology: () => folder({
      core_id: text(`${number}\n`),
      physical_package_id: text('0\n'),
      thread_siblings: text(`${one}\n`),
      thread_siblings_list: text(`${number}\n`),
      core_siblings: text(`${all}\n`),
      core_siblings_list: text(`${range(count)}\n`),
      package_cpus: text(`${all}\n`),
      package_cpus_list: text(`${range(count)}\n`)
    }),
    cache: () => folder(Object.fromEntries(CACHES.map((cache, index) => [`index${index}`, folder({
      id: text(`${number}\n`),
      number_of_sets: text(`${Number.parseInt(cache.size, 10) * 1024 / 64 / cache.ways}\n`),
      physical_line_partition: text('1\n'),
      level: text(`${cache.level}\n`),
      type: text(`${cache.type}\n`),
      size: text(`${cache.size}\n`),
      coherency_line_size: text('64\n'),
      ways_of_associativity: text(`${cache.ways}\n`),
      shared_cpu_list: text(`${number}\n`),
      shared_cpu_map: text(`${one}\n`)
    })])))
  })
}

const cpus: MadeDirectory = {
  kind: 'dir',
  list: (asker) => ['online', 'offline', 'possible', 'present', 'isolated', 'kernel_max', ...Array.from({ length: machineOf(asker.kernel).processors }, (_, i) => `cpu${i}`)],
  child: (name, asker) => {
    const count = machineOf(asker.kernel).processors
    if (name === 'online' || name === 'possible' || name === 'present') return text(`${range(count)}\n`)
    if (name === 'offline' || name === 'isolated') return text('\n')
    if (name === 'kernel_max') return text('8191\n')
    const number = /^cpu(\d{1,4})$/.exec(name)?.[1]
    return number !== undefined && Number(number) < count ? cpu(Number(number), count) : undefined
  }
}

const net: MadeDirectory = {
  kind: 'dir',
  list: async (asker) => (await cards(familyNet(asker.kernel))).map((each) => each.name),
  child: async (name, asker) => (await cards(familyNet(asker.kernel))).some((each) => each.name === name) ? card(name) : undefined
}

const node0: MadeDirectory = folder({
  cpulist: file((asker) => `${range(machineOf(asker.kernel).processors)}\n`),
  cpumap: file((asker) => `${mask(machineOf(asker.kernel).processors)}\n`),
  meminfo: file((asker) => `Node 0 MemTotal:       ${Math.floor(machineOf(asker.kernel).memory / 1024)} kB\n`),
  distance: text('10\n')
})

/** The size Linux gives a memory block on a computer of this kind. */
const BLOCK_BYTES = 128 * 1024 * 1024

/** The memory in blocks, each online and in the one node: what `lsmem` adds up. */
const memory: MadeDirectory = {
  kind: 'dir',
  list: (asker) => ['block_size_bytes', 'auto_online_blocks', ...Array.from({ length: blocks(asker) }, (_, i) => `memory${i}`)],
  child: (name, asker) => {
    if (name === 'block_size_bytes') return text(`${hex(BLOCK_BYTES, 1)}\n`)
    if (name === 'auto_online_blocks') return text('online\n')
    const number = /^memory(\d{1,6})$/.exec(name)?.[1]
    if (number === undefined || Number(number) >= blocks(asker)) return undefined
    return folder({
      state: text('online\n'),
      online: text('1\n'),
      removable: text('0\n'),
      phys_index: text(`${hex(Number(number), 8)}\n`),
      phys_device: text('0\n'),
      valid_zones: text('Normal\n'),
      node0: folder({})
    })
  }
}

const blocks = (asker: Asker): number => Math.max(1, Math.floor(machineOf(asker.kernel).memory / BLOCK_BYTES))

export function sysTree (): MadeNode {
  return folder({
    block: folder({}),
    dev: folder({ block: folder({}), char: folder({}) }),
    bus: folder({}),
    class: folder({ net, block: folder({}), thermal: folder({}), power_supply: folder({}) }),
    devices: folder({
      system: folder({ cpu: cpus, memory, node: folder({ node0, online: text('0\n'), possible: text('0\n') }) })
    }),
    fs: folder({
      cgroup: folder({
        'cgroup.controllers': text('cpu memory pids\n'),
        'cpu.max': text('max 100000\n'),
        'memory.max': text('max\n'),
        'memory.high': text('max\n'),
        'pids.max': text('max\n')
      })
    }),
    kernel: folder({ mm: folder({ transparent_hugepage: folder({ enabled: text('always [madvise] never\n'), defrag: text('always defer defer+madvise [madvise] never\n') }) }) })
  })
}
