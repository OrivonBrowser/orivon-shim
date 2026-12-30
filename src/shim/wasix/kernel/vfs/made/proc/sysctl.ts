// `/proc/sys`: the settings programs read before they size something.

import { ARENA_PAGES, PAGE } from '../../../../arena/layout.js'
import { threadCeiling } from '../../../family-resources.js'
import { LIMITS } from '../../../limits.js'
import { MOST_SEGMENTS } from '../../../shared/sysv.js'
import type { Kernel } from '../../../types.js'
import { machineOf, running } from '../machine.js'
import { file, folder, text, type MadeNode } from '../node.js'
import { kernelIdentity, UNAME } from './system.js'

const sharedBytes = (kernel: Kernel): number => Math.min(ARENA_PAGES * PAGE, kernel.resources.sharedMemoryBytes)
const value = (of: string | number): MadeNode => text(`${of}\n`)
const values = (entries: Record<string, string | number>): MadeNode => folder(Object.fromEntries(Object.entries(entries).map(([name, of]) => [name, value(of)])))

export function sysctlTree (): MadeNode {
  return folder({
    kernel: folder({
      hostname: file((a) => `${machineOf(a.kernel).hostname}\n`),
      domainname: value('(none)'),
      ostype: value(UNAME.sysname),
      osrelease: value(UNAME.release),
      version: value(UNAME.version),
      pid_max: value(4194304),
      'threads-max': file((a) => `${Math.min(a.kernel.resources.threads, threadCeiling())}\n`),
      random: folder({
        uuid: file(() => `${crypto.randomUUID()}\n`),
        boot_id: file((a) => `${kernelIdentity(a.kernel)}\n`),
        entropy_avail: value(256),
        poolsize: value(256)
      }),
      // What shmctl answers: all of the memory processes share.
      shmmax: file((a) => `${sharedBytes(a.kernel) - 1}\n`),
      shmall: file((a) => `${sharedBytes(a.kernel) / PAGE}\n`),
      shmmni: value(MOST_SEGMENTS),
      // Semaphores in a set, in all of them, operations in one call, and sets: what `semget` and `semop` hold to.
      sem: value(`32000\t${LIMITS.semaphores}\t500\t${LIMITS.semaphoreSets}`),
      msgmax: value(8192),
      msgmnb: value(16384),
      msgmni: value(LIMITS.messageQueues),
      ngroups_max: value(65536),
      cap_last_cap: value(40),
      overflowuid: value(65534),
      overflowgid: value(65534),
      core_pattern: value('core'),
      printk: value('4\t4\t1\t7'),
      tainted: value(0)
    }),
    vm: values({ overcommit_memory: 0, overcommit_ratio: 50, max_map_count: 65530, swappiness: 60, mmap_min_addr: 65536 }),
    fs: folder({
      'file-max': value(1048576),
      nr_open: value(LIMITS.descriptorsHard),
      'file-nr': file((a) => `${running(a.kernel).threads}\t0\t1048576\n`),
      'pipe-max-size': value(1048576),
      'pipe-user-pages-soft': value(16384),
      inotify: values({ max_user_watches: LIMITS.watches, max_user_instances: 128, max_queued_events: 16384 }),
      mqueue: values({ msg_max: 10, msgsize_max: 8192, queues_max: 256 })
    }),
    net: folder({
      core: values({ somaxconn: 4096, rmem_max: 212992, wmem_max: 212992, rmem_default: 212992, wmem_default: 212992, netdev_max_backlog: 1000 }),
      ipv4: values({
        ip_local_port_range: '32768\t60999', tcp_fin_timeout: 60, tcp_keepalive_time: 7200, tcp_keepalive_intvl: 75, tcp_keepalive_probes: 9,
        tcp_max_syn_backlog: 1024, tcp_rmem: '4096\t131072\t6291456', tcp_wmem: '4096\t16384\t4194304', tcp_syncookies: 1, ip_forward: 0, ip_default_ttl: 64,
        tcp_congestion_control: 'cubic', tcp_timestamps: 1, tcp_sack: 1,
        // Any program of the family binds any port; one under 1024 is never opened outside.
        ip_unprivileged_port_start: 0
      }),
      ipv6: folder({ conf: folder({ all: values({ disable_ipv6: 0 }) }) })
    })
  })
}
