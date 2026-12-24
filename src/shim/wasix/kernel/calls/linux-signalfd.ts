// `signalfd4` (74): the set is the sysroot's `sigset_t`, signal n at bit n-1.

import { E, refuse } from '../errno.js'
import { SignalFile } from '../events/signal-file.js'
import { NONBLOCK } from '../waiting/open-file.js'
import { int, pointer } from './linux-files.js'
import { IN_CLOEXEC, IN_NONBLOCK } from './linux-inotify.js'
import type { LinuxCalls } from './linux.js'

/** SIGKILL and SIGSTOP cannot be read this way, so they leave the set without a word. */
const NEVER_READ = (1n << 8n) | (1n << 18n)

export const linuxSignalfd: LinuxCalls = {
  74: (call, fdArg, maskPtr, sizeArg, flagsArg) => {
    const fd = int(fdArg)
    const flags = int(flagsArg)
    if ((flags & ~(IN_NONBLOCK | IN_CLOEXEC)) !== 0 || int(sizeArg) < 8) return -E.INVAL
    const at = pointer(maskPtr)
    if (at === 0) return -E.FAULT
    const mask = call.memory.readU64(at) & ~NEVER_READ
    if (fd === -1) {
      const file = new SignalFile(call.kernel, call.process, mask, (flags & IN_NONBLOCK) !== 0)
      return call.fds.add(file, { closeOnExec: (flags & IN_CLOEXEC) !== 0 })
    }
    const { file } = call.fds.need(fd)
    if (!(file instanceof SignalFile)) refuse(E.INVAL)
    const signals = file as SignalFile
    signals.mask = mask
    if ((flags & IN_NONBLOCK) !== 0) signals.flags |= NONBLOCK
    signals.stir()
    return fd
  }
}
