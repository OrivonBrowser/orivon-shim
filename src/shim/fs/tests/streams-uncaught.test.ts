// What an app's listener or callback on a file stream throws when the file's answer arrives: Node's uncaught
// exception (`process.on('uncaughtException')`), never swallowed, never the stream's own 'error', never an unhandled
// rejection of the promise the answer came on (../../uncaught.ts).

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakeFileHandle } from '../../tests/support/fake-file-handle.js'
import { captureUncaught } from '../../tests/support/uncaught-capture.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

function installFakeOrivon (initial?: Uint8Array): void {
  const fake = createFakeFileHandle(initial)
  ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({ fs: { open: async () => fake.handle } } as unknown as Orivon)
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

const messages = (values: unknown[]): string[] => (values as Error[]).map((error) => error.message)

describe('a listener of fs.ReadStream that throws is the process\'s uncaught exception', () => {
  it('\'open\'', async () => {
    installFakeOrivon(new Uint8Array([1, 2, 3]))
    const { createReadStream } = await import('../streams.js')
    const capture = captureUncaught()
    try {
      const stream = createReadStream('x')
      stream.on('open', () => { throw new Error('open threw') })
      await capture.settle()
      expect(capture.rejected).toEqual([])
      expect(messages(capture.uncaught)).toEqual(['open threw'])
      stream.destroy()
    } finally {
      capture.dispose()
    }
  })

  it('\'data\', and the stream is not destroyed with what the listener threw', async () => {
    installFakeOrivon(new Uint8Array([1, 2, 3]))
    const { createReadStream } = await import('../streams.js')
    const capture = captureUncaught()
    try {
      const stream = createReadStream('x')
      const errors: unknown[] = []
      stream.on('error', (error) => { errors.push(error) })
      stream.on('data', () => { throw new Error('data threw') })
      await capture.settle()
      expect(capture.rejected).toEqual([])
      expect(messages(capture.uncaught)).toEqual(['data threw'])
      expect(errors).toEqual([])
      stream.destroy()
    } finally {
      capture.dispose()
    }
  })
})

describe('a callback of fs.WriteStream that throws is the process\'s uncaught exception', () => {
  it('the callback of write()', async () => {
    installFakeOrivon()
    const { createWriteStream } = await import('../streams.js')
    const capture = captureUncaught()
    try {
      const stream = createWriteStream('x')
      stream.write('bytes', () => { throw new Error('write threw') })
      await capture.settle()
      expect(capture.rejected).toEqual([])
      expect(messages(capture.uncaught)).toEqual(['write threw'])
      stream.destroy()
    } finally {
      capture.dispose()
    }
  })
})
