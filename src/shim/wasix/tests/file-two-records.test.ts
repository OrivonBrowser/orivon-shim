// A file that has two records in one kernel: another program moved it while this one had it open, so its new name is a file this kernel has not met. Who has it
// open from before is told of what is done to it by the new name: such a file is not answered from a copy (kernel/vfs/thread-copies.ts).

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Oflags } from '../../wasi/preview1/flags.js'
import type { Call } from '../kernel/types.js'
import type { Descriptors } from '../kernel/descriptors.js'
import type { RegularFile } from '../kernel/vfs/file.js'
import { site, type Site } from './support/two-kernels.js'

let here: Site | undefined
const open: Descriptors[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const fds of open.splice(0)) await fds.closeAll(); await here?.end(); here = undefined })
const noCall = undefined as unknown as Call
const [READ, WRITE] = [2n | 4n, 64n]

async function held () {
  here = await site()
  const other = await here.family()
  const mine = await here.family()
  // Of the realm made last, as `mine` is.
  const [{ Descriptors }, { SharedReads }] = await Promise.all([import('../kernel/descriptors.js'), import('../shared-reads.js')])
  const of = here.of(mine)
  const fds = new Descriptors()
  fds.reads = new SharedReads(undefined, true)
  open.push(fds)
  const at = async (path: string, rights = READ | WRITE, oflags = 0): Promise<RegularFile> => await of.openPath(mine, noCall, { base: '/', path, follow: true, oflags, rights, fdflags: 0 }) as RegularFile
  const file = await at('d/t1')
  fds.add(file, { minimum: 3 })
  return { mine, other, of, fds, at, file }
}

type World = Awaited<ReturnType<typeof held>>
const wait = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }
/** The program asks again and again what `file` is, until its answers come from a copy, if they ever do. */
async function looks ({ mine, fds }: World, file: RegularFile): Promise<boolean> {
  for (let n = 0; n < 1000 && file.node.copy === undefined; n++) await mine.copies.asked(fds, file, Number((await file.stat()).size))
  return file.node.copy !== undefined
}
/** Another program moves `d/t1`, and this one has the turn after it, as by a lock. */
async function movedAway ({ mine, other }: World): Promise<void> {
  await here!.of(other).renamePath(other, undefined, '/', 'd/t1', '/', 'd/t3')
  mine.fresh.onTurn?.()
}
async function changedByName ({ at }: World, file: RegularFile): Promise<void> {
  const byName = await at('d/t3')
  expect((await byName.stat()).size).toBe(10n)
  await byName.setSize(3)
  expect((await file.stat()).size).toBe(3n)
  expect(new TextDecoder().decode(await file.readAt(0, 100))).toBe('fir')
  await byName.release()
}

describe('a file that has two records', () => {
  it('is as it was changed by the name another program gave it, once another file has the name it was opened by', async () => {
    const world = await held()
    await movedAway(world)
    await world.of.renamePath(world.mine, undefined, '/', 'd/t2', '/', 'd/t1')
    await wait(100)
    await looks(world, world.file)
    await changedByName(world, world.file)
  })

  it('is the same once a new file was made at the name it was opened by', async () => {
    const world = await held()
    await movedAway(world)
    const made = await world.at('d/t1', READ | WRITE, Oflags.CREAT)
    await wait(100)
    await looks(world, world.file)
    await changedByName(world, world.file)
    await made.release()
  })

  it.each([
    ['the name it was opened by', 0], ['its new name', 0], ['the name it was opened by', 10_000], ['its new name', 10_000]
  ] as const)('is as it was changed also right after it was looked at, by %s, the computer\'s clock set back by %i ms meanwhile', async (by, back) => {
    const world = await held()
    const now = Date.now
    vi.spyOn(Date, 'now').mockImplementation(() => now() - back)
    await movedAway(world)
    const byName = await world.at('d/t3')
    const [asked, changed] = by === 'its new name' ? [world.file, byName] : [byName, world.file]
    expect((await asked.stat()).size).toBe(10n)
    expect(new TextDecoder().decode(await asked.readAt(0, 4))).toBe('firs')
    expect((await asked.stat()).size).toBe(10n)
    await changed.setSize(3)
    expect((await asked.stat()).size).toBe(3n)
    expect(new TextDecoder().decode(await asked.readAt(0, 100))).toBe('fir')
    await byName.release()
  })

  it('is the same long after the other program ended', async () => {
    const world = await held()
    await here!.of(world.other).renamePath(world.other, undefined, '/', 'd/t1', '/', 'd/t3')
    world.other.release()
    await wait(100)
    const now = Date.now
    const later = vi.spyOn(Date, 'now').mockImplementation(() => now() + 120_000)
    try {
      await looks(world, world.file)
      await changedByName(world, world.file)
    } finally { later.mockRestore() }
  })
})

describe('a file the program made, with another program there', () => {
  it('is read from a copy until the other had its turn, and no more after it', async () => {
    const world = await held()
    const own = async (path: string): Promise<RegularFile> => {
      const file = await world.at(path, READ | WRITE, Oflags.CREAT | Oflags.EXCL)
      world.fds.add(file, { minimum: 3 })
      await file.write(noCall, new Uint8Array(100))
      return file
    }
    const [before, after] = [await own('d/before'), await own('d/after')]
    await wait(100)
    expect(await looks(world, before)).toBe(true)
    world.mine.fresh.onTurn?.()
    expect(await looks(world, before)).toBe(false)
    expect(await looks(world, after)).toBe(false)
  })
})
