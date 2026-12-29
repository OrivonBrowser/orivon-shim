// Named pipes, memory files, bytes moved between descriptors, path-only and unnamed files, and root's calls, run by a real
// program (fixtures/linux-moving.c). Each expected text is what the same source prints on Linux.

import esbuild from 'esbuild'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { vfsFor } from '../kernel/vfs/index.js'
import { removeLeft } from '../kernel/vfs/unnamed-left.js'
import { fakeLocks } from './support/fake-locks.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const run = async (name: string): Promise<RunResult> =>
  await runProgram(fixture('linux-moving'), { guestSource, args: ['linux-moving.wasm', name] })

describe('files beyond WASI', () => {
  it('gives a family named pipes', async () => {
    expect((await run('fifo')).stdout).toBe(`mkfifo ok
again EEXIST
is fifo 1 size 0
nonblock writer ENXIO
nonblock reader ok
read with no writer 0
now a writer ok
read empty EAGAIN
poll in 1
got 3 abc
end 0
blocking open got 13 from a thread
rdwr 1
unlink while open ok
still read 1 y
broken EPIPE
gone ENOENT
mknod fifo ok
rename ok
moved is fifo 1
mknod file ok
is file 1
mknod device EPERM
mkfifo no folder ENOENT
mkfifoat ok
`)
  })

  it('keeps memory files and moves bytes between descriptors', async () => {
    expect((await run('moving')).stdout).toBe(`memfd ok
write 8
regular 1 size 8 links 0
mapped abcdefgh
reopen ok
through proc 8 abcdefgh
seals 0
seal grow ok
grow EPERM
inside ok
truncate EPERM EPERM
seal write ok
write now EPERM
seal more EPERM
seals 15
plain seals 1 add EPERM
bad flags EINVAL
file seals EINVAL
copy_file_range 5 offsets 7 5 position 10
copy 5 23456
copy from position 2 then 0
copy flags EINVAL
sendfile 4 offset 4
copy 9 894560123
splice file to pipe 6
tee 6
tee copy 6 123456
splice pipe to file 6
spliced 6 123456
splice empty EAGAIN
splice no pipe EINVAL
pipe offset ESPIPE
vmsplice 8
read 8 vmsplice
vmsplice to file EBADF
splice at end 0
`)
  })

  it('opens a path to name it, and a file with no name', async () => {
    expect((await run('opens')).stdout).toBe(`path open ok
read EBADF
write EBADF
fstat ok 5
openat the dir ok
link itself 1
fchdir a path dir ok
path of nothing ENOENT
path dir on file ENOTDIR
tmpfile ok
links 0 size 7
linkat ok
linked reads 8 content!
tmpfile read only EINVAL
tmpfile on a file ENOTDIR
noatime ok
direct ok
ndelay ok
same 1 other 0
unknown EINVAL
`)
  })

  it('removes the unnamed files a tab that died left in a folder, and none that may be in use', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orivon-unnamed-'))
    try {
      mkdirSync(join(dir, 'tmp/opens'), { recursive: true })
      for (const [name, days] of [['old', 2], ['new', 0]] as const) {
        const file = join(dir, 'tmp/opens', `.#orivon-tmp-${name}`)
        writeFileSync(file, name)
        utimesSync(file, new Date(), new Date(Date.now() - days * 86_400_000))
      }
      const { stdout } = await runProgram(fixture('linux-moving'), { guestSource, dir, args: ['linux-moving.wasm', 'opens'] })
      expect(stdout).toContain('tmpfile ok\n')
      expect(readdirSync(join(dir, 'tmp/opens')).filter((name) => name.startsWith('.#'))).toEqual(['.#orivon-tmp-new'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('removes the unnamed files of a family that was ended, at the next start, and none of one that lives', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orivon-unnamed-'))
    try {
      const locks = fakeLocks()
      mkdirSync(join(dir, '.orivon-shim-unnamed'))
      mkdirSync(join(dir, 'a/b'), { recursive: true })
      for (const family of ['dead', 'live']) {
        writeFileSync(join(dir, '.orivon-shim-unnamed', family), JSON.stringify(['a', 'a/b', 'gone']))
        for (const folder of ['a', 'a/b']) writeFileSync(join(dir, folder, `.#orivon-tmp-${family}-1`), 'x')
      }
      let end = (): void => {}
      const living = locks.manager.request('orivon.wasix.lock:.orivon-shim-unnamed/live', {}, async () => { await new Promise<void>((resolve) => { end = resolve }) })
      let left: Promise<void> | undefined
      await runProgram(fixture('linux-moving'), { guestSource, dir, locks: locks.manager, args: ['linux-moving.wasm', 'opens'], onStart: (kernel) => { left = removeLeft(kernel, vfsFor(kernel)) } })
      await left
      const hidden = (folder: string): string[] => readdirSync(join(dir, folder)).filter((name) => name.startsWith('.#'))
      expect(hidden('a')).toEqual(['.#orivon-tmp-live-1'])
      expect(hidden('a/b')).toEqual(['.#orivon-tmp-live-1'])
      expect(readdirSync(join(dir, '.orivon-shim-unnamed'))).toContain('live')
      expect(readdirSync(join(dir, '.orivon-shim-unnamed'))).not.toContain('dead')
      end()
      await living
      await vi.waitFor(() => { expect(locks.held()).toEqual([]) })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('refuses what only root may do', async () => {
    expect((await run('denied')).stdout).toBe(`chroot EPERM
chroot missing ENOENT
mount EPERM
umount EPERM
umount2 EPERM
umount2 bad EINVAL
swapon EPERM
swapoff EPERM
acct EPERM
handle EINVAL
`)
  })
})
