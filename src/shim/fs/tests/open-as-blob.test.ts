// `fs.openAsBlob` over a real directory (tests/support/real-disk-fs.ts), each call run beside Node's own `node:fs` on a folder
// of its own (Node 24.11.1), with the cases of Node's test-blob-file-backed.js. The shim reads the file when it is called
// and checks that it is unchanged when the Blob is read.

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

async function shimSide (twin = false): Promise<Side> {
  const made = await createRealDiskFs()
  disk = made
  ;(globalThis as GlobalWithOrivon).orivon = (twin ? { ...made.orivon, [Symbol.for('orivon.synchronous')]: { fs: made.syncFs } } : made.orivon) as Orivon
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

/** Reads a Blob's stream to its end, running `between` after each chunk. */
async function drain (stream: ReadableStream<Uint8Array>, between: () => void = () => {}): Promise<number> {
  const reader = stream.getReader()
  let length = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return length
    length += value.length
    between()
  }
}

describe('a Blob of a file that changes, as Node\'s test-blob-file-backed.js has it', () => {
  const data = `${'a'.repeat(1000)}${'b'.repeat(2000)}`

  it('reads, combines and slices as Node\'s does', async () => {
    const answers = await both(async (side) => {
      nodeFs.writeFileSync(join(side.folder, 'a'), data)
      const blob = await side.openAsBlob(side.at('a'))
      const combined = await new Blob(['hello', blob, 'world']).text()
      const slices = await Promise.all([blob.slice(995, 1005), blob.slice(995, 1005).slice(), blob.slice(995).slice(0, 10), blob.slice(0, 1005).slice(995)].map(async (part) => await part.text()))
      const sliced = blob.slice(10, 20)
      return [await blob.text(), await blob.text(), combined, slices, await drain(blob.stream()), await drain(sliced.stream()), sliced.size]
    })
    expect(answers.shim).toEqual(answers.node)
  })

  it('fails every way of reading once the file has changed, a slice and a stream among them', async () => {
    const answers = await both(async (side) => {
      nodeFs.writeFileSync(join(side.folder, 'a'), data)
      const blob = await side.openAsBlob(side.at('a'))
      const slice = blob.slice(1, 5)
      nodeFs.writeFileSync(join(side.folder, 'a'), `${data}abc`)
      return await Promise.all([async () => await blob.text(), async () => await blob.arrayBuffer(), async () => await slice.text(), async () => await drain(blob.stream())].map(async (read) => (await failure(read)).text))
    })
    expect(answers.node).toEqual(Array(4).fill('NotReadableError 0 The blob could not be read'))
    expect(answers.shim).toEqual(answers.node)
  })

  it('fails a stream whose file changes while it is read, and an empty Blob whose file grew', async () => {
    const answers = await both(async (side) => {
      nodeFs.writeFileSync(join(side.folder, 'big'), data.repeat(100))
      nodeFs.writeFileSync(join(side.folder, 'empty'), '')
      const big = await side.openAsBlob(side.at('big'))
      const empty = await side.openAsBlob(side.at('empty'))
      const during = await failure(async () => await drain(big.stream(), () => { nodeFs.writeFileSync(join(side.folder, 'big'), 'changed') }))
      nodeFs.writeFileSync(join(side.folder, 'empty'), 'abc')
      return [during.text, (await failure(async () => await empty.text())).text, (await failure(async () => await empty.stream().getReader().read())).text]
    })
    expect(answers.shim).toEqual(answers.node)
  })

  it('reads a file larger than one piece', async () => {
    const side = await shimSide()
    const bytes = new Uint8Array(8 * 1024 * 1024 + 100).map((_, index) => index % 251)
    nodeFs.writeFileSync(join(side.folder, 'large'), bytes)
    const blob = await side.openAsBlob(side.at('large'))
    expect(Buffer.from(await blob.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true)
  })

  it('throws for a path that is not there from the call itself, where the synchronous channel is', async () => {
    const side = await shimSide(true)
    expect(await failure(() => side.openAsBlob(side.at('missing.txt')))).toEqual({ text: 'TypeError ERR_INVALID_ARG_VALUE Unable to open file as blob', synchronous: true })
  })

  it('answers a Blob that fails when read for a folder, as Node does', async () => {
    const run = async (side: Side): Promise<string> => {
      nodeFs.mkdirSync(join(side.folder, 'dir'))
      return (await failure(async () => await (await side.openAsBlob(side.at('dir'))).text())).text
    }
    if (HOST_IS_LINUX) expect(await run(nodeSide())).toBe('NotReadableError 0 The blob could not be read')
    expect(await run(await shimSide())).toBe('NotReadableError 0 The blob could not be read')
  })
})

describe('where openAsBlob differs from Node', () => {
  it('rejects for a path that is not there where there is no synchronous channel, which Node throws', async () => {
    const answers = await both(async (side) => await failure(() => side.openAsBlob(side.at('missing.txt'))))
    expect(answers.node).toEqual({ text: 'TypeError ERR_INVALID_ARG_VALUE Unable to open file as blob', synchronous: true })
    expect(answers.shim).toEqual({ text: answers.node.text, synchronous: false })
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
