// inotify in what the person picked (../kernel/events/picked.ts): another program of the computer writes there and tells
// nobody, so the kernel looks. The files are a real folder's, changed with Node's own fs.

import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Inotify } from '../kernel/events/inotify.js'
import { IN } from '../kernel/events/masks.js'
import { watchPicked } from '../kernel/events/picked.js'
import type { Call, Kernel } from '../kernel/types.js'
import { vfsFor } from '../kernel/vfs/index.js'
import { eventPath, placeOf } from '../kernel/vfs/places.js'

let disk: RealDiskFs
let folder = ''
let kernel: Kernel
/** How often a watched folder was looked at. */
let looks: { count: number }
/** What this test watches by, released after it. */
const watched: Inotify[] = []

beforeEach(async () => {
  disk = await createRealDiskFs()
  folder = join(disk.root, 'orivon', 'picked', 'id')
  mkdirSync(join(folder, 'inner'), { recursive: true })
  writeFileSync(join(folder, 'kept.txt'), 'one')
  // A count of this test's own: a look that an earlier one began may end while this one runs.
  const mine = looks = { count: 0 }
  const { stat, readdir } = disk.orivon.fs
  const fs = { ...disk.orivon.fs, stat: async (path: string) => { mine.count++; return await stat(path) }, readdir: async (path: string) => { mine.count++; return await readdir(path) } }
  kernel = { options: { fs }, processes: new Map() } as unknown as Kernel
})
afterEach(async () => {
  for (const instance of watched.splice(0)) instance.release()
  vi.useRealTimers()
  await disk.cleanup()
})

const call = { wait: async (_sources: unknown, check: () => unknown) => check() } as unknown as Call

/** Watches `path`; `heard()` answers what was told since, as `<mask in hex> <name>`. */
async function watching (path: string): Promise<{ readonly heard: () => Promise<string[]>, readonly instance: Inotify }> {
  const instance = new Inotify(true)
  watched.push(instance)
  const place = placeOf(path)
  const made = vfsFor(kernel).events.watch(instance, eventPath(place) as string, true, IN.CREATE | IN.DELETE | IN.MODIFY | IN.CLOSE_WRITE | IN.DELETE_SELF)
  if (made === 'exists') throw new Error('it was watched before')
  await watchPicked(kernel, place, instance.watches.get(made.wd)!)
  return {
    instance,
    heard: async () => {
      const bytes = await instance.read(call, 1 << 16).catch(() => new Uint8Array(0))
      const view = new DataView(bytes.buffer)
      const told: string[] = []
      for (let at = 0; at < bytes.length;) {
        const length = view.getUint32(at + 12, true)
        told.push(`${view.getUint32(at + 4, true).toString(16)} ${new TextDecoder().decode(bytes.subarray(at + 16, at + 16 + length)).replaceAll('\0', '')}`)
        at += 16 + length
      }
      return told
    }
  }
}

const inRealTime = setTimeout

/** Lets `ms` pass, with real time in between for the disk to answer. */
async function pass (ms: number): Promise<void> {
  for (let done = 0; done < ms; done += 50) {
    await vi.advanceTimersByTimeAsync(50)
    await new Promise((resolve) => { inRealTime(resolve, 3) })
  }
}

describe('a watched folder the person picked', () => {
  it('tells what another program makes, changes, renames and removes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const { heard } = await watching('/orivon/picked/id')
    await pass(4500)
    expect(await heard()).toEqual([])
    writeFileSync(join(folder, 'new.txt'), 'new')
    writeFileSync(join(folder, 'kept.txt'), 'longer')
    await pass(4500)
    expect((await heard()).sort()).toEqual(['100 new.txt', '2 kept.txt', '8 kept.txt'])
    renameSync(join(folder, 'new.txt'), join(folder, 'other.txt'))
    await pass(4500)
    expect((await heard()).sort()).toEqual(['100 other.txt', '200 new.txt'])
    rmSync(join(folder, 'kept.txt'))
    await pass(4500)
    expect(await heard()).toEqual(['200 kept.txt'])
  }, 30_000)

  it('tells a change made the moment the watch is there, also beside one that is watched already', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const outer = await watching('/orivon/picked/id')
    writeFileSync(join(folder, 'kept.txt'), 'longer')
    const inner = await watching('/orivon/picked/id/inner')
    writeFileSync(join(folder, 'inner', 'new.txt'), 'new')
    await pass(6500)
    expect((await outer.heard()).filter((one) => one.endsWith('kept.txt')).sort()).toEqual(['2 kept.txt', '8 kept.txt'])
    expect(await inner.heard()).toContain('100 new.txt')
  }, 30_000)

  it('is looked at once for all who watch it, and no more once nobody does', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const [one, other] = [await watching('/orivon/picked/id'), await watching('/orivon/picked/id')]
    await pass(4500)
    writeFileSync(join(folder, 'new.txt'), 'new')
    await pass(4500)
    expect(await one.heard()).toEqual(['100 new.txt'])
    expect(await other.heard()).toEqual(['100 new.txt'])
    one.instance.release()
    writeFileSync(join(folder, 'more.txt'), 'new')
    await pass(4500)
    expect(await other.heard()).toEqual(['100 more.txt'])
    other.instance.release()
    await pass(4500)
    const looked = looks.count
    await pass(10_000)
    expect(looks.count).toBe(looked)
  }, 30_000)

  it('leaves the app\'s own files to those who change them', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    mkdirSync(join(disk.root, 'own'))
    const { heard } = await watching('/orivon/app/own')
    writeFileSync(join(disk.root, 'own', 'new.txt'), 'new')
    await pass(4500)
    expect(await heard()).toEqual([])
    expect(looks.count).toBe(0)
  }, 30_000)
})
