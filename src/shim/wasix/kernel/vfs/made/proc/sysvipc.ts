// `/proc/sysvipc`: the family's System V objects, a line each, under the headings Linux writes.

import { ipcState } from '../../../ipc-objects/state.js'
import type { IpcObject } from '../../../ipc-objects/table.js'
import { segmentsFor } from '../../../shared/sysv.js'
import { file, folder, lines, type MadeNode } from '../node.js'

const row = (...cells: Array<readonly [number | string, number]>): string => cells.map(([value, width]) => String(value).padStart(width)).join(' ')

/** The columns every kind starts with: the key, the identifier and the mode in octal. */
const head = (object: { key: number, id: number, mode: number }): Array<readonly [number | string, number]> =>
  [[object.key | 0, 10], [object.id, 10], [object.mode.toString(8).padStart(4), 5]]

const owners = ({ uid, gid, cuid, cgid }: { uid: number, gid: number, cuid: number, cgid: number }): Array<readonly [number, number]> =>
  [[uid, 5], [gid, 5], [cuid, 5], [cgid, 5]]

const named = (object: IpcObject): Array<readonly [number | string, number]> => head({ key: object.key, id: object.id, mode: object.perm.mode })

export function sysvipcFolder (): MadeNode {
  return folder({
    msg: file((a) => lines([
      '       key      msqid perms      cbytes       qnum lspid lrpid   uid   gid  cuid  cgid      stime      rtime      ctime',
      ...ipcState(a.kernel).queues.all().map((q) => row(...named(q), [q.bytes, 11], [q.messages.length, 10], [q.lastSender, 5], [q.lastReceiver, 5],
        ...owners(q.perm), [q.stime, 10], [q.rtime, 10], [q.ctime, 10]))
    ])),
    sem: file((a) => lines([
      '       key      semid perms      nsems   uid   gid  cuid  cgid      otime      ctime',
      ...ipcState(a.kernel).semaphores.all().map((s) => row(...named(s), [s.count, 10], ...owners(s.perm), [s.otime, 10], [s.ctime, 10]))
    ])),
    shm: file((a) => {
      const segments = segmentsFor(a.kernel)
      return lines([
        '       key      shmid perms                  size  cpid  lpid nattch   uid   gid  cuid  cgid      atime      dtime      ctime                   rss                  swap',
        ...segments.all().map((s) => row(...head(s), [s.size, 21], [s.cpid, 5], [s.lpid, 5], [segments.attached(s), 6],
          ...owners(s), [s.atime, 10], [s.dtime, 10], [s.ctime, 10], [s.size, 21], [0, 21]))
      ])
    })
  })
}
