// The file system of one kernel. The kernel's own parts use `vfsFor(kernel).openDirectory(path)` for the folders a
// program starts with.

import { Served } from '../programs/served.js'
import type { Kernel } from '../types.js'
import { Vfs } from './vfs.js'

export { DirectoryFile } from './directory.js'
export { writeFilestat } from './filestat.js'
export { Vfs }

const systems = new WeakMap<Kernel, Vfs>()

export function vfsFor (kernel: Kernel): Vfs {
  let vfs = systems.get(kernel)
  if (vfs === undefined) {
    vfs = new Vfs(kernel.options.fs, new Served(kernel.options.fetchFile))
    vfs.onMoved = (moved) => {
      for (const process of kernel.processes.values()) (process as { cwd: string }).cwd = moved(process.cwd)
    }
    systems.set(kernel, vfs)
  }
  return vfs
}
