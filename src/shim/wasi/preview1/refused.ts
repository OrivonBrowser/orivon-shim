// The preview1 calls this host does not serve, each refused by name with
// a console line, never a silent stub (A135).

import type { HostContext } from '../context.js'
import { Errno } from '../errno.js'
import type { ImportFamily } from './family.js'

const NO_SIGNALS = 'a WASI program has no signals here'

export function refusedFunctions (ctx: HostContext): ImportFamily {
  const refuse = (call: string, why: string, errno: number = Errno.NOTSUP) => {
    ctx.warnOnce(call, why)
    return errno
  }
  // Preview 1 sockets act only on a descriptor the host handed over, and
  // this host hands over none, so a valid descriptor is never a socket.
  const socketCall = (fd: number) => ctx.fds.get(fd) === undefined ? Errno.BADF : Errno.NOTSOCK

  return {
    sync: {
      proc_raise: () => refuse('proc_raise', NO_SIGNALS, Errno.NOSYS),
      sock_accept: socketCall,
      sock_recv: socketCall,
      sock_send: socketCall,
      sock_shutdown: socketCall
    },
    ops: {}
  }
}
