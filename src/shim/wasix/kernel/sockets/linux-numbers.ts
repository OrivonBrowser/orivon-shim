// The numbers a program passes and reads on the socket calls, as the C library's headers have them. Levels and options
// keep WASIX's numbers where it has them, so a program built against plain WASIX headers means the same; what WASIX has
// no number for is 0x10000 plus Linux's own.

export const AF = { UNSPEC: 0, INET: 1, INET6: 2, UNIX: 3, NETLINK: 16, PACKET: 17 } as const
export const SOCK = { STREAM: 1, DGRAM: 2, RAW: 3, SEQPACKET: 4, NONBLOCK: 0x4000, CLOEXEC: 0x2000, TYPE: 0xf } as const
export const MSG = {
  OOB: 0x1, PEEK: 0x2, DONTROUTE: 0x4, CTRUNC: 0x8, TRUNC: 0x20, DONTWAIT: 0x40, EOR: 0x80, WAITALL: 0x100,
  CONFIRM: 0x800, ERRQUEUE: 0x2000, NOSIGNAL: 0x4000, MORE: 0x8000, WAITFORONE: 0x10000, CMSG_CLOEXEC: 0x40000000
} as const
export const SOL_SOCKET = 0x7fffffff
export const SCM = { RIGHTS: 1, CREDENTIALS: 2 } as const
/** Errnos the preview1 table does not have, as `errno.h` numbers them. */
export const EX = { SOCKTNOSUPPORT: 238, TOOMANYREFS: 240 } as const
