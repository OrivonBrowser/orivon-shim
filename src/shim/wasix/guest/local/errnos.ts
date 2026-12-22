// The errnos the guest's own functions answer. A bad pointer is MEMVIOLATION here, as Wasmer answers for these calls.

export const Errno = {
  SUCCESS: 0,
  FAULT: 21,
  INVAL: 28,
  NOMEM: 48,
  NOTSUP: 58,
  OVERFLOW: 61,
  MEMVIOLATION: 78
} as const
