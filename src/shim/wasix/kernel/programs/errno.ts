// The preview1 errnos that finding, starting and waiting for a program answer with. They are positions in the witx
// `errno` list, which is the ABI.

export const Err = {
  '2BIG': 1,
  ACCES: 2,
  AGAIN: 6,
  BADF: 8,
  CHILD: 12,
  FAULT: 21,
  INTR: 27,
  INVAL: 28,
  LOOP: 32,
  NAMETOOLONG: 37,
  NOENT: 44,
  NOEXEC: 45,
  NOTDIR: 54,
  NOTSUP: 58
} as const
