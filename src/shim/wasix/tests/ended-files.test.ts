// The files of a program that has ended, or of one that closed a descriptor another of its threads still writes through:
// the calls under way finish first, then the locks go, then the file is closed for good.

import { describe, expect, it } from 'vitest'
import type { FileHandle } from '../../../contracts/handles.js'
import type { WasiFs } from '../../wasi/context.js'
import { Descriptors, onReleased } from '../kernel/descriptors.js'
import type { OpenFile } from '../kernel/types.js'
import { RegularFile } from '../kernel/vfs/file.js'
import { Freshness } from '../kernel/vfs/fresh.js'
import { Handles } from '../kernel/vfs/handles.js'
import { Nodes } from '../kernel/vfs/nodes.js'

const turn = async (): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, 5) }) }

/** One open file over a store whose writes wait to be let through; `log` says what reached the store and what was let go, in order. */
async function opened (): Promise<{ table: Descriptors, file: RegularFile, log: string[], letThrough: () => void }> {
  const log: string[] = []
  const waiting: Array<() => void> = []
  const fs = {
    open: async () => {
      log.push('open')
      return {
        write: async ({ data }: { data: Uint8Array }) => {
          await new Promise<void>((resolve) => { waiting.push(resolve) })
          log.push(`written ${String(data[0])}`)
          return data.length
        },
        stat: async () => ({ size: 0, isFile: true, isDirectory: false, mtimeMs: 0 }),
        close: async () => { log.push('close') }
      } as unknown as FileHandle
    }
  } as unknown as WasiFs
  const nodes = new Nodes()
  const node = nodes.of('db')
  const handle = await new Handles(fs, nodes).open('db', 'r+')
  handle.adopt(node)
  const file = new RegularFile(handle, node, 0, 0xffn, new Freshness())
  const table = new Descriptors()
  table.add(file as unknown as OpenFile)
  return { table, file, log, letThrough: () => { waiting.shift()?.() } }
}

describe('a file with calls under way when it is closed', () => {
  it('keeps its locks until the last write of an ended program is down, and is never opened again', async () => {
    const { table, file, log, letThrough } = await opened()
    onReleased(file as unknown as OpenFile, () => { log.push('flock let go') })
    table.onClosed = () => { log.push('record locks let go') }
    // One write is with the store, and one waits its turn on the same descriptor.
    const writes = [file.write(undefined, Uint8Array.of(1)), file.write(undefined, Uint8Array.of(2))]
    await turn()
    const closing = table.closeAll()
    await turn()
    expect(log).toEqual(['open'])
    letThrough()
    await turn()
    expect(log).toEqual(['open', 'written 1'])
    letThrough()
    await closing
    expect(await Promise.all(writes)).toEqual([1, 1])
    expect(log).toEqual(['open', 'written 1', 'written 2', 'record locks let go', 'flock let go', 'close'])
  })

  it('is let go at once where nothing is under way', async () => {
    const { table, file, log } = await opened()
    table.onClosed = () => { log.push('record locks let go') }
    onReleased(file as unknown as OpenFile, () => { log.push('flock let go') })
    const closing = table.closeAll()
    expect(log).toEqual(['open', 'record locks let go', 'flock let go'])
    await closing
    expect(log).toEqual(['open', 'record locks let go', 'flock let go', 'close'])
  })

  it('refuses a call made after it was closed', async () => {
    const { table, file, log } = await opened()
    await table.closeAll()
    await expect(file.writeAt(0, Uint8Array.of(3))).rejects.toMatchObject({ errno: 8 })
    expect(log).toEqual(['open', 'close'])
  })
})
