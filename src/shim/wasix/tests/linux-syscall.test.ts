// syscall(2) by number (fixtures/linux-syscall.c). The expected text is what the same source prints on Linux.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const LINUX = `wrong value: -1 EAGAIN
wrong value, shared: -1 EAGAIN
relative timeout: -1 ETIMEDOUT
waited that long: 1
bad nanoseconds: -1 EINVAL
negative seconds: -1 EINVAL
absolute, now: -1 ETIMEDOUT
absolute, later: -1 ETIMEDOUT
waited that long: 1
absolute, now: -1 ETIMEDOUT
absolute, later: -1 ETIMEDOUT
waited that long: 1
bitset of nothing: -1 EINVAL
wake bitset of nothing: -1 EINVAL
unaligned: -1 EINVAL
unaligned wake: -1 EINVAL
null: -1 EFAULT
clock flag on a wake: -1 ENOSYS
no such operation: -1 ENOSYS
wake nobody: 0 0
requeue nobody: 0 0
cmp_requeue wrong value: -1 EAGAIN
wake one: 1 0
returned: 1
wake the rest: 2 0
wake the bitset: 2 0
cmp_requeue: 3 0
all returned: 3
wake_op that passes: 2 0
other: 7
wake_op that does not: 0 0
other: -2
wake_op shifted: 0 0
other: 16
lock: 0 0
holds my id: 1
lock twice: -1 EDEADLK
trylock of another's: -1 EAGAIN
unlock of another's: -1 EPERM
marked waited for: 1
lock after the owner: 0 0
now mine: 1
unlock: 0 0
unlock while waited for: 0 0
free: 1
wake a library wait: 1 0
a library wake ends a wait: 1
wake another process: 1 0
child: 7
rt_sigqueueinfo: EPERM
ptrace: ESRCH
kcmp: ESRCH
process_vm_readv: ok
set_robust_list: EINVAL
eventfd2: EINVAL
epoll_ctl: EFAULT
pipe2: EINVAL
tkill: ESRCH
tgkill: ESRCH
pidfd_getfd reads: taken
pidfd_getfd: EBADF
pidfd_getfd: EINVAL
pidfd_getfd: EBADF
written: rw-s offset 0, inode 1, mapped-file
read only: r--s offset 131072, inode 1, mapped-file
anonymous: rw-s offset 0, inode 1, zero (deleted)
unmapped: not listed
`

describe('syscall', () => {
  it('waits and wakes on futexes, and answers the numbers the host has, as Linux does', async () => {
    const result = await runProgram(fixture('linux-syscall', 'asyncify'), { guestSource, args: ['linux-syscall.wasm'] })
    expect(result.stdout).toBe(LINUX)
    expect(result.code).toBe(0)
  }, 30_000)
})
