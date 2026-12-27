// Stores that come while the kernel brings a mapped file and the mappings of it together: none is lost, in memory or in the file.

import esbuild from 'esbuild'
import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { LIMITS } from '../kernel/limits.js'
import { takeSeen } from '../kernel/shared/copies-of.js'
import { exchange } from '../kernel/shared/exchange.js'
import type { StoredCopies } from '../kernel/vfs/mapped.js'
import { openPath } from '../kernel/vfs/open.js'
import { Positioned } from '../kernel/vfs/positioned.js'
import { Vfs } from '../kernel/vfs/vfs.js'
import { createRealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Oflags } from '../../wasi/preview1/flags.js'
import { endPrograms, program } from './support/mapping-program.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'
import { settle, store, world } from './support/shared-world.js'

const PAGE = 65536
const WRITE = 3
afterEach(endPrograms)

describe('two mappings that share a part of a file, with threads that store in both', () => {
  let guestSource = ''
  beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

  // Of a kernel that looks at a byte and then writes it, one run in two or three shows it: hence several.
  it.each([['every 2 ms', 2], ['as often as in a page', undefined]])('keep what each thread stored, written back %s', async (_, writeBackMs) => {
    const linux = readFileSync(new URL('fixtures/mapped-race.expected.txt', import.meta.url), 'utf8')
    for (let run = 0; run < 5; run++) {
      const result = await runProgram(fixture('mapped-race'), { guestSource, ...(writeBackMs === undefined ? {} : { writeBackMs }) })
      expect(result.stdout).toBe(linux)
    }
  }, 120_000)
})

describe('bytes exchanged with memory that is stored in', () => {
  it('change where they are what they were and are to be another, wherever the pieces start in a word', () => {
    const [LENGTH, STORED] = [23, 200]
    for (let live = 0; live < 4; live++) for (let held = 0; held < 4; held++) for (let given = 0; given < 4; given++) for (let length = 0; length <= LENGTH; length++) {
      const memory = new Uint8Array(new SharedArrayBuffer(LENGTH + 8), live, length).fill(1)
      const [was, is] = [new Uint8Array(new ArrayBuffer(LENGTH + 8), held, length).fill(1), new Uint8Array(new ArrayBuffer(LENGTH + 8), given, length)]
      is.forEach((_, at) => { is[at] = at % 3 === 0 ? 1 : 2 })
      // A thread stored in every fifth.
      for (let at = 0; at < length; at += 5) memory[at] = STORED
      exchange(memory, was, is)
      expect([...memory]).toEqual([...is].map((byte, at) => at % 5 === 0 ? STORED : byte))
      const around = new Uint8Array(memory.buffer)
      expect([...around.subarray(0, live), ...around.subarray(live + length)].every((byte) => byte === 0)).toBe(true)
    }
  })
})

describe('what comes while a mapping is written to its file', () => {
  const page = '.'.repeat(PAGE)

  it('from a program that shares its memory is not undone', async () => {
    const disk = store(page)
    const [copying, sharing] = [program(disk.file), world(disk.file)]
    const at = await sharing.mmap(PAGE)
    expect(await copying.map(PAGE, PAGE, 0, 0, WRITE)).toBe(0)
    copying.put(PAGE + 10, 'copy')
    const writing = disk.hold('write')
    const written = copying.msync(PAGE, PAGE)
    await writing
    sharing.put(at + 20, 'shared')
    disk.release('write')
    await written
    expect(sharing.seen(at + 8, 20)).toBe('..copy......shared..')
    await sharing.msync(at, PAGE)
    expect(disk.text(28).slice(8)).toBe('..copy......shared..')
    expect(copying.seen(PAGE + 8, 20)).toBe('..copy......shared..')
    sharing.exit()
  })

  it('from a program that shares its memory is seen by the one that writes', async () => {
    const disk = store(page)
    const [copying, sharing] = [program(disk.file), world(disk.file)]
    const at = await sharing.mmap(PAGE)
    expect(await copying.map(PAGE, PAGE, 0, 0, WRITE)).toBe(0)
    copying.put(PAGE + 10, 'copy')
    sharing.put(at + 20, 'shared')
    await copying.msync(PAGE, PAGE)
    for (const seen of [copying.seen(PAGE + 8, 20), sharing.seen(at + 8, 20), disk.text(28).slice(8)]) expect(seen).toBe('..copy......shared..')
    sharing.exit()
  })

  it('from another mapping is not undone where there is no room to keep what the file held', async () => {
    const disk = store(page + page + page)
    const { kernel, map, msync, put, seen } = program(disk.file)
    takeSeen(kernel, LIMITS.sharedMemoryBytes)
    expect([await map(PAGE, 2 * PAGE, 0, 0, WRITE), await map(4 * PAGE, 2 * PAGE, 0, PAGE, WRITE)]).toEqual([0, 0])
    put(2 * PAGE + 10, 'one')
    put(4 * PAGE + 20, 'other')
    await msync(PAGE, 2 * PAGE)
    expect(seen(4 * PAGE + 8, 18)).toBe('..one.......other.')
    await msync(4 * PAGE, 2 * PAGE)
    expect(disk.text().slice(PAGE + 8, PAGE + 26)).toBe('..one.......other.')
  })

  it('from a call that began before the file was mapped is in the file', async () => {
    const disk = store(page)
    const writing = disk.hold('write')
    const written = disk.file.writeAt(20, new TextEncoder().encode('before'))
    await writing
    const { map, msync, put, seen } = program(disk.file)
    const mapped = map(PAGE, PAGE, 0, 0, WRITE).then(async () => {
      put(PAGE + 10, 'after')
      const reading = disk.hold('read')
      const stored = msync(PAGE, PAGE)
      await reading
      disk.release('read')
      return await stored
    })
    // The mapping waits for the write; a while, to see that it does.
    await settle()
    disk.release('write')
    await written
    await mapped
    expect(disk.text(28).slice(8)).toBe('..after.....before..')
    expect(seen(PAGE + 8, 20)).toBe('..after.....before..')
  })
})

describe('a mapped file emptied by an open', () => {
  it('is empty for its mappings before the open does anything else', async () => {
    const disk = await createRealDiskFs()
    try {
      const vfs = new Vfs(disk.orivon.fs)
      const open = async (oflags: number) => await openPath(vfs, undefined, { base: '/', path: 'file', follow: true, oflags, rights: 2n | 64n, fdflags: 0 })
      const first = await open(Oflags.CREAT)
      const lengths: number[] = []
      const copy: StoredCopies = { write: async () => {}, resized: (length) => { lengths.push(length) } }
      if (first instanceof Positioned && first.node !== undefined) first.node.copies = [copy]
      let looked: number[] | undefined
      const targetOf = vfs.links.targetOf.bind(vfs.links)
      vfs.links.targetOf = async (key, stat) => { looked = [...lengths]; return await targetOf(key, stat) }
      const second = await open(Oflags.CREAT | Oflags.TRUNC)
      expect([looked, lengths]).toEqual([[0], [0]])
      for (const file of [first, second]) await file.release()
    } finally {
      await disk.cleanup()
    }
  })
})
