// The files a program sees at the paths the page serves. Under `/run/user` they are in memory, as on Linux: each is a
// socket to `stat`, in a folder its user alone may enter. A path elsewhere is connected to and is no file.

import type { PageSocket } from '../sockets/page-protocol.js'
import { mountInMemory } from './places.js'
import type { Vfs } from './vfs.js'

const MOUNT = '/run/user'

export function markPageSockets (vfs: Vfs, sockets: readonly PageSocket[]): void {
  const under = sockets.filter((socket) => socket.path.startsWith(`${MOUNT}/`))
  if (under.length === 0) return
  mountInMemory(MOUNT)
  const memory = vfs.memory({ mount: MOUNT })
  for (const { path } of under) {
    const parts = path.slice(MOUNT.length + 1).split('/')
    for (let depth = 1; depth <= parts.length; depth++) {
      const key = parts.slice(0, depth).join('/')
      if (memory.find(key) !== undefined) continue
      if (depth < parts.length) {
        memory.mkdir(key)
        const folder = memory.find(key)
        if (folder !== undefined) folder.mode = 0o700
      } else {
        const node = memory.create(key)
        node.socket = true
        node.mode = 0o777
      }
    }
  }
}
