// What the app writes into its downloads folder is handed to the browser once per content, when it has been quiet.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handToBrowser } from '../downloads-out.js'
import { QUIET_MS, watchDownloads, type WatchedFs } from '../downloads-watch.js'

function setup (): { write: (name: string, text: string) => void, clicked: string[], document: Document } {
  const files = new Map<string, Uint8Array>()
  const clicked: string[] = []
  const document = {
    defaultView: { URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} } },
    createElement: () => { const link = { href: '', download: '', rel: '', click: () => { clicked.push(link.download) } }; return link }
  } as unknown as Document
  let heard: (kind: string, name: string) => void = () => {}
  const fs: WatchedFs = {
    watch: (_path, _options, listener) => { heard = listener },
    promises: {
      stat: async (path) => { if (!files.has(path)) throw new Error('ENOENT'); return { isFile: () => true } },
      readFile: async (path) => files.get(path)!
    }
  }
  watchDownloads('/d', fs, document, () => {})
  return { clicked, document, write: (name, text) => { files.set(`/d/${name}`, new TextEncoder().encode(text)); heard('change', name) } }
}

const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(QUIET_MS)
  // The digest is computed off the fake clock.
  vi.useRealTimers()
  await new Promise((resolve) => setTimeout(resolve, 20))
  vi.useFakeTimers()
}

describe('the watch of the downloads folder', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('hands a file over once it is quiet, once per content, and never an unfinished one', async () => {
    const { write, clicked } = setup()
    write('a.txt', 'one')
    write('a.txt', 'one, two')
    write('a.txt.part', 'half')
    await settle()
    write('a.txt', 'one, two')
    await settle()
    expect(clicked).toEqual(['a.txt'])
    write('a.txt', 'three')
    await settle()
    expect(clicked).toEqual(['a.txt', 'a.txt'])
  })

  it('leaves what another part handed over itself', async () => {
    const { write, clicked, document } = setup()
    handToBrowser(document, 'b.txt', new Blob(['mine']))
    write('b.txt', 'mine')
    await settle()
    expect(clicked).toEqual(['b.txt'])
  })
})
