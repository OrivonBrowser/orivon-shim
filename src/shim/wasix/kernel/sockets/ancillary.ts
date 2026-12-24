// What travels with bytes on a Unix socket: descriptors in flight, who sent them, and where a datagram came from. A
// file in flight is held open until a receiver takes it or the message is thrown away.

import { USER } from '../../../user.js'
import { holdFile } from '../descriptors.js'
import type { OpenFile, Process } from '../types.js'
import type { Attached } from '../waiting/conduit.js'
import type { Flights } from './flights.js'
import type { UnixName } from './sockaddr.js'

export interface Credentials { readonly pid: number, readonly uid: number, readonly gid: number }

/** Who the process is, as a receiver of `SCM_CREDENTIALS` or `SO_PEERCRED` hears it. */
export function credentialsOf (process: Process): Credentials {
  const own = (process as { readonly credentials?: Process['credentials'] }).credentials ?? USER
  return { pid: process.pid, uid: own.uid, gid: own.gid }
}

export interface FlyingFile { readonly file: OpenFile, readonly done: () => void | Promise<void> }

export class Ancillary implements Attached {
  readonly files: FlyingFile[]
  constructor (readonly credentials: Credentials, files: readonly OpenFile[] = [], readonly from?: UnixName, flights?: Flights) {
    this.files = files.map((file) => ({ file, done: flights === undefined ? holdFile(file) : flights.board(file) }))
  }

  drop (): void {
    for (const flying of this.files.splice(0)) {
      const released = flying.done()
      if (released !== undefined) released.catch((error) => { console.error('orivon WASIX host: a file in flight was not released', error) })
    }
  }
}
