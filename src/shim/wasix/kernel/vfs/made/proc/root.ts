// `/proc`: the folders of the family's processes, and the files about the computer.

import type { KernelThread } from '../../../process.js'
import { file, link, type Asker, type MadeDirectory, type MadeNode } from '../node.js'
import { locksText } from './locks.js'
import { mountsText } from './mounts.js'
import { netFolder } from './net.js'
import { processFolder, threadFolder } from './process.js'
import { sysctlTree } from './sysctl.js'
import { sysvipcFolder } from './sysvipc.js'
import { systemEntries } from './system.js'

/** The thread that asks, where the asker is one: the kernel's own walks have none. */
type WithThread = Asker & { readonly thread?: KernelThread }

export function procTree (): MadeDirectory {
  const fixed: Record<string, () => MadeNode> = {
    ...Object.fromEntries(Object.entries(systemEntries()).map(([name, node]) => [name, () => node])),
    sys: () => sysctlTree(),
    net: () => netFolder(),
    sysvipc: () => sysvipcFolder(),
    mounts: () => file(() => mountsText()),
    locks: () => file((a) => locksText(a)),
    self: () => link((a) => String(a.process.pid), { through: (a) => processFolder(a.kernel, a.process) }),
    'thread-self': () => link((a: WithThread) => `${a.process.pid}/task/${a.thread?.tid ?? a.process.pid}`, {
      through: (a: WithThread) => a.thread === undefined ? processFolder(a.kernel, a.process) : threadFolder(a, a.thread)
    })
  }
  return {
    kind: 'dir',
    list: (a) => [...Object.keys(fixed), ...[...a.kernel.processes.keys()].map(String)],
    child: (name, a) => {
      if (Object.hasOwn(fixed, name)) return fixed[name]!()
      const process = /^\d{1,7}$/.test(name) ? a.kernel.processes.get(Number(name)) : undefined
      if (process !== undefined) return processFolder(a.kernel, process)
      // A thread's number reaches its folder too, without being listed.
      for (const each of a.kernel.processes.values()) if (/^\d{1,7}$/.test(name) && each.threads.has(Number(name))) return processFolder(a.kernel, each)
      return undefined
    }
  }
}
