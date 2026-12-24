// When `sync_file_range` waits for the disk (kernel/calls/linux-moving.ts): each wait costs a program tens of milliseconds.

import { expect, it, vi } from 'vitest'
import { linuxMoving } from '../kernel/calls/linux-moving.js'
import { E } from '../kernel/errno.js'
import type { Call } from '../kernel/types.js'
import { Positioned } from '../kernel/vfs/positioned.js'

const sync = vi.fn(async () => {})
const file = Object.assign(Object.create(Positioned.prototype) as Positioned, { kind: 'file', sync })
const call = { fds: { need: () => ({ file }) } } as unknown as Call
const range = async (flags: number): Promise<unknown> => await linuxMoving[84]?.(call, 5n, 0n, 0n, BigInt(flags), 0n, 0n)

it.each([
  ['nothing asked, as RocksDB does to learn whether the call is there', 0, 0],
  ['SYNC_FILE_RANGE_WRITE', 2, 0],
  ['SYNC_FILE_RANGE_WAIT_BEFORE', 1, 1],
  ['SYNC_FILE_RANGE_WAIT_AFTER', 4, 1],
  ['all three, what a program that wants its data on the disk asks', 7, 1]
])('%s', async (_name, flags, syncs) => {
  sync.mockClear()
  expect(await range(flags)).toBe(0)
  expect(sync).toHaveBeenCalledTimes(syncs)
})

it('refuses a flag there is not', async () => {
  expect(await range(8)).toBe(-E.INVAL)
})
