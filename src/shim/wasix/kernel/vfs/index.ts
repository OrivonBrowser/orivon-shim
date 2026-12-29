// The file system of one kernel. The kernel's own parts use `vfsFor(kernel).openDirectory(path)` for the folders a
// program starts with.

import { KernelProcess } from '../process.js'
import { Served } from '../programs/served.js'
import type { Kernel } from '../types.js'
import { Vfs } from './vfs.js'
import { markPageSockets } from './page-marks.js'
import { servePageDevices } from '../input/page-device.js'
import { bootTime } from './made/machine.js'

export { DirectoryFile } from './directory.js'
export { writeFilestat } from './filestat.js'
export { Vfs }

const systems = new WeakMap<Kernel, Vfs>()

/** The kernel's file system if anything has asked for one. */
export function vfsOf (kernel: Kernel): Vfs | undefined {
  return systems.get(kernel)
}

export function vfsFor (kernel: Kernel): Vfs {
  let vfs = systems.get(kernel)
  if (vfs === undefined) {
    vfs = new Vfs(kernel.options.fs, new Served(kernel.options.fetchFile, kernel.options))
    vfs.brought = kernel.options.brought
    vfs.onMoved = (moved) => {
      for (const process of kernel.processes.values()) if (process instanceof KernelProcess) process.followFolder(moved)
    }
    vfs.onRemoved = (path) => {
      for (const process of kernel.processes.values()) if (process.cwd === path) (process as KernelProcess).cwdRemoved = path
    }
    systems.set(kernel, vfs)
    if (kernel.options.sockets !== undefined) markPageSockets(vfs, kernel.options.sockets)
    if (kernel.options.devices !== undefined) servePageDevices(vfs, kernel.options.devices, bootTime(kernel))
  }
  return vfs
}
