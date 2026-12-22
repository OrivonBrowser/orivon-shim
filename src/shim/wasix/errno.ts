// Every errno a call may answer, by name: preview1's numbering, shared by the kernel and the guest.

import { errnoName } from '../wasi/errno.js'

function numbers (): Readonly<Record<string, number>> {
  const all: Record<string, number> = {}
  for (let value = 0; errnoName(value) !== undefined; value++) all[errnoName(value) as string] = value
  // WASIX's own: a pointer outside the program's memory, which Wasmer answers for one.
  all.MEMVIOLATION = 78
  return all
}

/** `E.AGAIN`, `E.BADF`, ...: preview1's numbering. */
export const E = numbers() as Readonly<Record<
'SUCCESS' | '2BIG' | 'ACCES' | 'ADDRINUSE' | 'ADDRNOTAVAIL' | 'AFNOSUPPORT' | 'AGAIN' | 'ALREADY' | 'BADF' | 'BADMSG' |
'BUSY' | 'CANCELED' | 'CHILD' | 'CONNABORTED' | 'CONNREFUSED' | 'CONNRESET' | 'DEADLK' | 'DESTADDRREQ' | 'DOM' | 'DQUOT' |
'EXIST' | 'FAULT' | 'FBIG' | 'HOSTUNREACH' | 'IDRM' | 'ILSEQ' | 'INPROGRESS' | 'INTR' | 'INVAL' | 'IO' | 'ISCONN' | 'ISDIR' |
'LOOP' | 'MFILE' | 'MLINK' | 'MSGSIZE' | 'MULTIHOP' | 'NAMETOOLONG' | 'NETDOWN' | 'NETRESET' | 'NETUNREACH' | 'NFILE' |
'NOBUFS' | 'NODEV' | 'NOENT' | 'NOEXEC' | 'NOLCK' | 'NOLINK' | 'NOMEM' | 'NOMSG' | 'NOPROTOOPT' | 'NOSPC' | 'NOSYS' |
'NOTCONN' | 'NOTDIR' | 'NOTEMPTY' | 'NOTRECOVERABLE' | 'NOTSOCK' | 'NOTSUP' | 'NOTTY' | 'NXIO' | 'OVERFLOW' | 'OWNERDEAD' |
'PERM' | 'PIPE' | 'PROTO' | 'PROTONOSUPPORT' | 'PROTOTYPE' | 'RANGE' | 'ROFS' | 'SPIPE' | 'SRCH' | 'STALE' | 'TIMEDOUT' |
'TXTBSY' | 'XDEV' | 'NOTCAPABLE' | 'MEMVIOLATION', number>>
