// What the threads' copy of a file may hold when a program that tells nobody writes the file: one of the computer in a picked folder, or a server that answers over
// the network after it wrote. A copy that nobody read since the last look is looked at before it is read again, and a word from outside has each looked at.
import { readFile, utimes, writeFile, appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { localFunctions } from '../guest/local/index.js'
import { signalsFunctions } from '../guest/local/signals.js'
import type { Guest } from '../guest/types.js'
import { Descriptors } from '../kernel/descriptors.js'
import type { Call } from '../kernel/types.js'
import type { RegularFile } from '../kernel/vfs/file.js'
import { openPath } from '../kernel/vfs/open.js'
import { Vfs } from '../kernel/vfs/vfs.js'
import { arrived } from '../../fs/outside.js'
import { SharedReads } from '../shared-reads.js'

let disk: RealDiskFs | undefined
const made: Array<{ vfs: Vfs, fds: Descriptors }> = []
afterEach(async () => { for (const { vfs, fds } of made.splice(0)) { await fds.closeAll(); vfs.release() }; await disk?.cleanup(); disk = undefined })
const noCall = undefined as unknown as Call
const [BUFFER, IOVS, RESULT, PASSED] = [1024, 16, 512, 99]
const [READ, WRITE] = [2n | 4n, 64n]
const wait = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }
const at = (n: number): number => (n * 7 + (n >> 8)) & 255
const bytesOf = (from: number, length: number): number[] => Array.from({ length }, (_, n) => at(from + n))

async function program () {
  disk = await createRealDiskFs()
  const vfs = new Vfs(disk.orivon.fs as never)
  const fds = new Descriptors()
  fds.reads = new SharedReads(undefined, true)
  made.push({ vfs, fds })
  const memory = new GuestMemory()
  memory.bind(new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }))
  const guest = { run: { reads: fds.reads.buffer, copies: fds.reads.copies }, channel: { lent: false }, memory, attend: () => {}, call: () => PASSED } as unknown as Guest
  const own = Object.fromEntries(localFunctions(guest, [signalsFunctions])) as Record<string, (...args: never[]) => number>
  const open = async (path: string, rights = READ): Promise<RegularFile> => await openPath(vfs, noCall, { base: '/', path, follow: true, oflags: 0, rights, fdflags: 0 }) as RegularFile
  const thread = (fd: number, length: number, offset: bigint): number[] | undefined => {
    memory.u32(IOVS, BUFFER); memory.u32(IOVS + 4, length)
    const errno = own.fd_pread!(...[fd, IOVS, 1, offset, RESULT] as never[])
    return errno === PASSED ? undefined : [...memory.bytes(BUFFER, memory.readU32(RESULT))]
  }
  const end = (fd: number): number | undefined => own.fd_seek!(...[fd, 0n, 2, RESULT] as never[]) === PASSED ? undefined : memory.readU32(RESULT)
  const old = async (name: string, size: number): Promise<void> => {
    await writeFile(join(disk!.root, name), Uint8Array.from(bytesOf(0, size)))
    const then = new Date(Date.now() - 60_000)
    await utimes(join(disk!.root, name), then, then)
  }
  await wait(400)
  return { vfs, fds, open, thread, end, old }
}

describe('a file another program writes, which tells nobody', () => {
  it('is not read whole at each read of a child that inherited it and can have no copy', async () => {
    const { vfs, fds, open, old } = await program()
    await old('data', 400_000)
    const file = await open('/data')
    fds.add(file, { minimum: 3 })
    // As kernel.ts gives a program that inherits its files its reads.
    const child = fds.copy() as Descriptors
    child.tellIn(new SharedReads(undefined, true, undefined, false))
    const whole = vi.spyOn(file, 'fromStore')
    for (let n = 0; n < 50; n++) { await file.read(noCall, 1000); await vfs.copies.read(child, file) }
    expect(whole.mock.calls.length).toBeLessThanOrEqual(1)
    await child.closeAll()
  })

  it('keeps what another program added at its end while this one paused, and this one writes behind it', async () => {
    const { vfs, fds, open, thread, end, old } = await program()
    await old('log', 1000)
    const file = await open('/log', READ | WRITE)
    fds.add(file, { minimum: 3 })
    for (let n = 0; n < 4; n++) { await file.readAt(0, 1); await vfs.copies.read(fds, file) }
    expect(thread(3, 2, 0n)).toEqual(bytesOf(0, 2))
    await wait(1500)
    // A program of the computer adds a line, and nobody tells.
    await appendFile(join(disk!.root, 'log'), 'NATIVE LINE\n')
    await wait(3000)
    const stat = await vfs.stat('/', '/log', true, undefined)
    const place = end(3) ?? await file.seek(0n, 2)
    expect([Number(stat.size), place, Number((await file.stat()).size)]).toEqual([1012, 1012, 1012])
    await file.write(noCall, new TextEncoder().encode('OURS\n'))
    await file.sync()
    expect((await readFile(join(disk!.root, 'log'))).subarray(1000).toString()).toBe('NATIVE LINE\nOURS\n')
  }, 20_000)

  it('is read anew after a word from the network, which its writer may have sent', async () => {
    const { vfs, fds, open, thread, old } = await program()
    await old('net', 1000)
    const file = await open('/net')
    fds.add(file, { minimum: 3 })
    for (let n = 0; n < 4; n++) { await file.readAt(0, 1); await vfs.copies.read(fds, file) }
    await writeFile(join(disk!.root, 'net'), new Uint8Array(1000).fill(9))
    arrived()
    expect(thread(3, 2, 0n)).toBeUndefined()
    expect([...await file.readAt(0, 2)]).toEqual([9, 9])
  })
})
