// fs.watch and fs.watchFile in a picked folder the browser watches (DirectoryHandle.watch). Without the member the folder
// is looked at from time to time instead: watch-picked.test.ts.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWatchingDirectoryHandle } from '../../tests/support/watching-directory-handle.js'
import { loadShim, rejectionOf, unloadShim, type Coded } from './support/shim-on-disk.js'

afterEach(unloadShim)

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

async function picked () {
  const { fs } = await loadShim('worker')
  const { registerPickedDirectory } = await import('../../../shim-electron/picked-paths.js')
  const fake = createWatchingDirectoryHandle()
  const folder = registerPickedDirectory(fake.handle)
  return { fs, fake, folder }
}

function record (watcher: import('../watch.js').FSWatcher) {
  const events: string[] = []
  watcher.on('change', (kind: string, name: string) => { events.push(`${kind} ${name}`) })
  const errors: Coded[] = []
  watcher.on('error', (error: Coded) => { errors.push(error) })
  return { events, errors }
}

const until = async (check: () => unknown): Promise<void> => { await vi.waitFor(() => { expect(check()).toBeTruthy() }) }

describe('fs.watch of a picked folder the browser watches', () => {
  it('says rename for a name that came or went and change for new bytes, each once', async () => {
    const { fs, fake, folder } = await picked()
    const watcher = fs.watch(folder)
    const { events } = record(watcher)
    await until(() => fake.watched().length === 1)
    await fs.promises.writeFile(`${folder}/a`, 'one')
    await until(() => events.length === 1)
    fake.tell('content', 'a')
    await until(() => events.length === 2)
    await fs.promises.unlink(`${folder}/a`)
    await until(() => events.length === 3)
    fake.tell('content', 'gone')
    await until(() => events.length === 4)
    expect(events).toEqual(['rename a', 'change a', 'rename a', 'rename gone'])
    expect(fake.calls.filter((call) => call.startsWith('readdir'))).toEqual([])
    watcher.close()
    await until(() => fake.watched().length === 0)
  })

  it('hears below a folder only when recursive, with the path from the watched folder', async () => {
    const { fs, fake, folder } = await picked()
    await fake.handle.mkdir('d')
    await fake.handle.mkdir('d/e')
    const flat = fs.watch(`${folder}/d`)
    const deep = fs.watch(`${folder}/d`, { recursive: true })
    const seenFlat = record(flat)
    const seenDeep = record(deep)
    await until(() => fake.watched().length === 2)
    await fake.handle.writeFile('d/e/x', bytes('x'))
    await fake.handle.writeFile('d/y', bytes('y'))
    await until(() => seenFlat.events.length === 1 && seenDeep.events.length === 2)
    expect(seenFlat.events).toEqual(['rename y'])
    expect(seenDeep.events).toEqual(['rename e/x', 'rename y'])
    flat.close()
    deep.close()
  })

  it('watches a file in the folder through the folder it is in', async () => {
    const { fs, fake, folder } = await picked()
    fake.put('d/f', '1')
    const watcher = fs.watch(`${folder}/d/f`)
    const { events } = record(watcher)
    await until(() => fake.watched().includes('d'))
    await fake.handle.writeFile('d/other', bytes('x'))
    await fake.handle.writeFile('d/f', bytes('22'))
    await until(() => events.length === 1)
    await fake.handle.rm('d/f')
    await until(() => events.length === 2)
    expect(events).toEqual(['change f', 'rename f'])
    watcher.close()
  })

  it('tells what a folder holds when more changed than could be kept', async () => {
    const { fs, fake, folder } = await picked()
    fake.put('d/a', '1')
    fake.put('d/e/b', '1')
    const watcher = fs.watch(`${folder}/d`, { recursive: true })
    const { events } = record(watcher)
    await until(() => fake.watched().length === 1)
    fake.tell('missed', 'd/e')
    await until(() => events.length === 2)
    expect(events).toEqual(['rename e', 'rename e/b'])
    watcher.close()
  })

  it('says rename for the watched folder going away, and nothing after, as Node does', async () => {
    const { fs, fake, folder } = await picked()
    await fake.handle.mkdir('d')
    const watcher = fs.watch(`${folder}/d`)
    const { events, errors } = record(watcher)
    await until(() => fake.watched().length === 1)
    await fake.handle.rm('d', { recursive: true })
    await until(() => events.length === 1)
    expect(events).toEqual(['rename d'])
    expect(errors).toEqual([])
    watcher.close()
  })

  it.each([
    ['notFound', 'ENOENT'],
    ['revoked', 'ENOENT']
  ])('ends with an error event when the browser refuses with %s', async (code, errno) => {
    const { fs, fake, folder } = await picked()
    fake.refuse(code)
    const watcher = fs.watch(folder)
    const { errors } = record(watcher)
    const closed = vi.fn()
    watcher.on('close', closed)
    await until(() => errors.length === 1)
    expect(errors[0]).toMatchObject({ code: errno, syscall: 'watch', path: folder })
    expect(closed).not.toHaveBeenCalled()
  })

  it('ends with an error event when the pick is lost, and the promise form throws it', async () => {
    const { fs, fake, folder } = await picked()
    const watcher = fs.watch(folder)
    const { errors } = record(watcher)
    await until(() => fake.watched().length === 1)
    fake.lose()
    await until(() => errors.length === 1)
    expect(errors[0]).toMatchObject({ code: 'ENOENT', syscall: 'watch' })

    const failed = rejectionOf(async () => { for await (const _ of fs.promises.watch(folder)) { /* none */ } })
    await until(() => fake.watched().length === 1)
    fake.lose('revoked')
    expect(await failed).toMatchObject({ code: 'ENOENT' })
  })

  it('asks again while the browser is busy, and watches', async () => {
    const { fs, fake, folder } = await picked()
    fake.refuse('limit')
    const watcher = fs.watch(folder)
    const { events, errors } = record(watcher)
    await until(() => fake.calls.filter((call) => call.startsWith('watch')).length >= 2)
    fake.refuse(undefined)
    await until(() => fake.watched().length === 1)
    await fake.handle.writeFile('new', bytes('x'))
    await until(() => events.length === 1)
    expect(events).toEqual(['rename new'])
    expect(errors).toEqual([])
    watcher.close()
  })

  it.each([
    ['refuses every watch', async (fake: ReturnType<typeof createWatchingDirectoryHandle>) => { fake.refuse('limit') }],
    ['ends a recursive watch that grew past it', async (fake: ReturnType<typeof createWatchingDirectoryHandle>) => {
      await vi.advanceTimersByTimeAsync(10)
      fake.lose('limit')
    }]
  ])('looks from time to time where the browser\'s limit %s', async (_name, meet) => {
    const { fs, fake, folder } = await picked()
    vi.useFakeTimers()
    try {
      const { events, errors } = record(fs.watch(folder, { recursive: true }))
      await meet(fake)
      await vi.advanceTimersByTimeAsync(10_000)
      await fake.handle.writeFile('new', bytes('x'))
      await vi.advanceTimersByTimeAsync(4000)
      expect(events).toEqual(['rename new'])
      expect(errors).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('looks from time to time where the call has no method, as inside a Worker of an older browser', async () => {
    const { fs, fake, folder } = await picked()
    fake.refuse(undefined, 'the page has no method watch')
    vi.useFakeTimers()
    try {
      const watcher = fs.watch(folder)
      const { events, errors } = record(watcher)
      await vi.advanceTimersByTimeAsync(2000)
      await fake.handle.writeFile('new', bytes('x'))
      await vi.advanceTimersByTimeAsync(2000)
      expect(events).toEqual(['rename new'])
      expect(errors).toEqual([])
      watcher.close()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('fs.watchFile of a picked file the browser watches', () => {
  it('hears a change long before its interval, and stops watching with unwatchFile', async () => {
    const { fs, fake, folder } = await picked()
    fake.put('f', '1')
    const sizes: Array<[number, number]> = []
    fs.watchFile(`${folder}/f`, { interval: 1_000_000 }, (now, before) => { sizes.push([now.size, before.size]) })
    await until(() => fake.watched().length === 1 && fake.calls.filter((call) => call === 'stat f').length >= 2)
    await fake.handle.writeFile('f', bytes('22'))
    await until(() => sizes.length === 1)
    await fake.handle.rm('f')
    await until(() => sizes.length === 2)
    expect(sizes).toEqual([[2, 1], [0, 2]])
    fs.unwatchFile(`${folder}/f`)
    await until(() => fake.watched().length === 0)
  })

  it('polls at its interval once the watch is gone', async () => {
    const { fs, fake, folder } = await picked()
    fake.put('f', '1')
    const sizes: number[] = []
    fs.watchFile(`${folder}/f`, { interval: 20 }, (now) => { sizes.push(now.size) })
    await until(() => fake.watched().length === 1)
    fake.lose('revoked')
    fake.put('f', '333')
    await until(() => sizes.includes(3))
    fs.unwatchFile(`${folder}/f`)
  })
})
