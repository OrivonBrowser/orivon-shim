// `/proc/locks`: the locks of the family's files, a line each, as Linux writes them. A lock of an open file description
// (`F_OFD_SETLK`) has no process, so -1 stands for one. Locks of other programs that share no kernel are not listed.

import { heldLocks } from '../../../calls/linux-locks.js'
import { Lock, TO_THE_END, type Owner } from '../../../locks.js'
import { FILES_DEVICE } from '../../filestat.js'
import { lines, type Asker } from '../node.js'

const hex = (value: bigint): string => value.toString(16).padStart(2, '0')

export function locksText (asker: Asker): string {
  const out: string[] = []
  for (const { identity, ranges, flocks } of heldLocks(asker.kernel)) {
    const inode = (identity as { readonly ino?: bigint }).ino ?? 0n
    const file = `${hex(FILES_DEVICE >> 8n)}:${hex(FILES_DEVICE & 0xffn)}:${inode}`
    const line = (family: string, type: number, pid: number, start: bigint, end: string): void => {
      out.push(`${out.length + 1}: ${family.padEnd(6)} ADVISORY  ${type === Lock.WRITE ? 'WRITE' : 'READ '} ${pid} ${file} ${start} ${end}`)
    }
    const pidOf = (owner: Owner): number => 'pid' in owner ? owner.pid : -1
    for (const range of ranges) {
      line('pid' in range.owner ? 'POSIX' : 'OFDLCK', range.type, pidOf(range.owner), range.start, range.end >= TO_THE_END ? 'EOF' : String(range.end - 1n))
    }
    // A flock belongs to an open file: Linux names the process that took it, which here is any that has it open.
    for (const [open, type] of flocks) {
      const holder = [...asker.kernel.processes.values()].find((each) => [...each.fds.entries()].some(([, one]) => one.file === open))
      line('FLOCK', type, holder?.pid ?? -1, 0n, 'EOF')
    }
  }
  return lines(out)
}
