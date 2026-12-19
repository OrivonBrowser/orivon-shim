// `fs.openAsBlob` over a real directory (tests/support/real-disk-fs.ts), each call run beside Node's own `node:fs` on a folder
// of its own (Node 24.11.1). What differs is written as a difference: the shim reads the file when it is called, where
// Node's Blob reads it when the Blob is read.

import nodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

interface Side {
  /** Not async: a call that throws must throw, so a test can tell it from one that rejects. */
  readonly openAsBlob: (path: unknown, options?: unknown) => Promise<Blob>
  /** The folder the call's relative paths are in. */
  readonly folder: string
  readonly at: (path: string) => string
}

let disk: RealDiskFs | undefined
const nodeFolders: string[] = []

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
  for (const folder of nodeFolders.splice(0)) nodeFs.rmSync(folder, { recursive: true, force: true })
})

function nodeSide (): Side {
  const folder = nodeFs.mkdtempSync(join(tmpdir(), 'orivon-blob-'))
  nodeFolders.push(folder)
  return { openAsBlob: (path, options) => (nodeFs.openAsBlob as (...args: unknown[]) => Promise<Blob>)(path, ...(options === undefined ? [] : [options])), folder, at: (path) => join(folder, path) }
}

async function shimSide (): Promise<Side> {
  const made = await createRealDiskFs()
  disk = made
  ;(globalThis as GlobalWithOrivon).orivon = made.orivon
  const fs = await import('../fs.js')
  return { openAsBlob: (path, options) => (fs.openAsBlob as (...args: unknown[]) => Promise<Blob>)(path, ...(options === undefined ? [] : [options])), folder: made.root, at: (path) => path }
}

async function both<T> (run: (side: Side) => Promise<T>): Promise<{ node: T, shim: T }> {
  const node = await run(nodeSide())
  const shim = await run(await shimSide())
  return { node, shim }
}

/** What a call raised, as `name code message`, whether it threw or rejected, and whether it threw before it returned a promise. */
async function failure (call: () => Promise<unknown>): Promise<{ text: string, synchronous: boolean }> {
  let promise: Promise<unknown>
  try {
    promise = call()
  } catch (error) {
    const raised = error as Error & { code?: string }
    return { text: `${raised.name} ${raised.code ?? ''} ${raised.message}`, synchronous: true }
  }
  try {
    await promise
    return { text: 'none', synchronous: false }
  } catch (error) {
    const raised = error as Error & { code?: string }
    return { text: `${raised.name} ${raised.code ?? ''} ${raised.message}`, synchronous: false }
  }
}

describe('openAsBlob', () => {
  it('answers a promise of a Blob holding the file, with its size and bytes', async () => {
    const answers = await both(async (side) => {
      nodeFs.writeFileSync(join(side.folder, 'a.bin'), new Uint8Array([0, 1, 2, 250, 255]))
      const pending = side.openAsBlob(side.at('a.bin'))
      const blob = await pending
      return {
        promise: pending instanceof Promise, blob: blob instanceof Blob, size: blob.size, type: blob.type,
        bytes: [...new Uint8Array(await blob.arrayBuffer())], slice: [...new Uint8Array(await blob.slice(1, 3).arrayBuffer())]
      }
    })
    expect(answers.node).toEqual({ promise: true, blob: true, size: 5, type: '', bytes: [0, 1, 2, 250, 255], slice: [1, 2] })
    expect(answers.shim).toEqual(answers.node)
  })

  it('reads text, and an empty file is an empty Blob', async () => {
    const answers = await both(async (side) => {
      nodeFs.writeFileSync(join(side.folder, 'a.txt'), 'hello world')
      nodeFs.writeFileSync(join(side.folder, 'empty.txt'), '')
      const text = await (await side.openAsBlob(side.at('a.txt'))).text()
      const empty = await side.openAsBlob(side.at('empty.txt'))
      return [text, empty.size, await empty.text()]
    })
    expect(answers.node).toEqual(['hello world', 0, ''])
    expect(answers.shim).toEqual(answers.node)
  })

  it('gives the Blob the `type` option, and takes a file: URL, a Buffer or a path', async () => {
    const answers = await both(async (side) => {
      nodeFs.writeFileSync(join(side.folder, 't.txt'), 'x')
      const typed = await side.openAsBlob(side.at('t.txt'), { type: 'text/plain' })
      const falsy = await side.openAsBlob(side.at('t.txt'), { type: false })
      const zero = await side.openAsBlob(side.at('t.txt'), { type: 0 })
      const buffer = await side.openAsBlob(Buffer.from(side.at('t.txt')))
      return [typed.type, falsy.type, zero.type, buffer.size]
    })
    expect(answers.node).toEqual(['text/plain', '', '', 1])
    expect(answers.shim).toEqual(answers.node)
    const side = await shimSide()
    nodeFs.writeFileSync(join(side.folder, 'u.txt'), 'url')
    expect((await side.openAsBlob(new URL('file:///orivon/app/u.txt'))).size).toBe(3)
  })

  it('checks its arguments before it reads, as Node does, and throws rather than reject', async () => {
    const calls: Array<[string, (side: Side) => Promise<unknown>]> = [
      ['no path', (side) => side.openAsBlob(undefined)],
      ['a number for a path', (side) => side.openAsBlob(5)],
      ['a null byte', (side) => side.openAsBlob('a\0b')],
      ['null options', (side) => side.openAsBlob(side.at('t.txt'), null)],
      ['a string for options', (side) => side.openAsBlob(side.at('t.txt'), 'x')],
      ['an array for options', (side) => side.openAsBlob(side.at('t.txt'), [])],
      ['a number for the type', (side) => side.openAsBlob(side.at('t.txt'), { type: 5 })]
    ]
    for (const [name, call] of calls) {
      const answers = await both(async (side) => await failure(() => call(side)))
      expect(answers.shim, name).toEqual(answers.node)
      expect(answers.node.synchronous, name).toBe(true)
      expect(answers.node.text, name).not.toBe('none')
    }
  })
})

describe('where openAsBlob differs from Node', () => {
  it('fails for a path that is not there with Node\'s TypeError, which Node throws and the shim rejects with', async () => {
    const answers = await both(async (side) => await failure(() => side.openAsBlob(side.at('missing.txt'))))
    expect(answers.node).toEqual({ text: 'TypeError ERR_INVALID_ARG_VALUE Unable to open file as blob', synchronous: true })
    expect(answers.shim).toEqual({ text: answers.node.text, synchronous: false })
  })

  it('holds the bytes the file had when it was called, where Node\'s Blob fails to read once the file has changed', async () => {
    const answers = await both(async (side) => {
      nodeFs.writeFileSync(join(side.folder, 'c.txt'), 'before')
      const blob = await side.openAsBlob(side.at('c.txt'))
      nodeFs.writeFileSync(join(side.folder, 'c.txt'), 'after, and longer')
      return await failure(async () => await blob.text())
    })
    expect(answers.node.text).toBe('NotReadableError 0 The blob could not be read')
    expect(answers.shim.text).toBe('none')
  })

  // Node on Windows reads a folder's Blob as empty; Node on Linux, whose answer this sets the shim's beside, fails the read.
  it.skipIf(!HOST_IS_LINUX)('rejects for a folder with the read\'s own error, where Node answers a Blob that fails when it is read', async () => {
    const answers = await both(async (side) => {
      nodeFs.mkdirSync(join(side.folder, 'dir'))
      return await failure(async () => await (await side.openAsBlob(side.at('dir'))).text())
    })
    expect(answers.node.text).toBe('NotReadableError 0 The blob could not be read')
    expect(answers.shim.text).toMatch(/^Error EISDIR /)
  })

  it('lets the platform\'s Blob normalise the type, where Node keeps what it is given', async () => {
    const answers = await both(async (side) => {
      nodeFs.writeFileSync(join(side.folder, 'u.txt'), 'x')
      return (await side.openAsBlob(side.at('u.txt'), { type: 'TEXT/Plain' })).type
    })
    expect(answers.node).toBe('TEXT/Plain')
    expect(answers.shim).toBe('text/plain')
  })

  it('refuses a path outside the app\'s files as every fs call does', async () => {
    const side = await shimSide()
    expect((await failure(() => side.openAsBlob('/etc/hosts'))).text).toMatch(/^Error EACCES /)
  })
})
