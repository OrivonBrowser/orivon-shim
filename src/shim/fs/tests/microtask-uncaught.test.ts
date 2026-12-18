// What an app's callback or listener throws when the shim runs it from a microtask it queued (a watcher's 'change'
// and 'close', the callback of a close that came after the stream's own): Node's uncaught exception
// (`process.on('uncaughtException')`). A page reports a throw of a bare microtask to the window's 'error' event
// alone, so each case also holds that the throw left through `process.nextTick` (./support's `windowOnly`,
// ../../uncaught.ts).

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakeFileHandle } from '../../tests/support/fake-file-handle.js'
import { capturing, expectUncaught } from '../../tests/support/uncaught-capture.js'
import { FORK_LIVENESS_SYMBOL } from '../../worker/symbols.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

function installFakeOrivon (): void {
  const files = new Map<string, Uint8Array>()
  ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({
    fs: {
      stat: async (path: string) => {
        if (path === 'users') return { size: 0, isFile: false, isDirectory: true, mtimeMs: 0 }
        throw Object.assign(new Error('ENOENT'), { name: 'OrivonError', code: 'notFound', platformCode: 'ENOENT' })
      },
      readFileSync: (path: string) => {
        if (path === 'users') throw Object.assign(new Error('EISDIR'), { name: 'OrivonError', code: 'invalid', platformCode: 'EISDIR' })
        throw Object.assign(new Error('ENOENT'), { name: 'OrivonError', code: 'notFound', platformCode: 'ENOENT' })
      },
      writeFile: async (path: string, data: Uint8Array) => { files.set(path, data) },
      open: async () => createFakeFileHandle().handle
    }
  } as unknown as Orivon)
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  delete (globalThis as unknown as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
  vi.resetModules()
})

const thrower = (message: string) => (): never => { throw new Error(message) }

describe('an fs.WriteStream\'s close(callback) once the stream has closed', () => {
  it('a callback that throws is the process\'s uncaught exception', async () => {
    installFakeOrivon()
    const { createWriteStream } = await import('../streams.js')
    const stream = createWriteStream('x')
    await new Promise<void>((resolve) => { stream.once('close', () => { resolve() }); stream.end() })
    const capture = await capturing(() => { stream.close(thrower('close callback threw')) })
    expectUncaught(capture, ['close callback threw'])
  })
})

describe('an fs.FSWatcher', () => {
  it('a \'change\' listener that throws is the process\'s uncaught exception, and the watcher goes on', async () => {
    installFakeOrivon()
    const fs = await import('../fs.js')
    const watcher = fs.watch('users', { persistent: false })
    const seen: string[] = []
    watcher.on('change', (_type, name) => { seen.push(String(name)); throw new Error('change listener threw') })
    const capture = await capturing(async () => {
      await new Promise<void>((resolve, reject) => { fs.writeFile('users/a.json', 'x', (error) => { if (error === null) resolve(); else reject(error) }) })
    })
    watcher.close()
    expectUncaught(capture, ['change listener threw', 'change listener threw'])
    expect(seen).toEqual(['a.json', 'a.json'])
  })

  it('a \'close\' listener that throws is the process\'s uncaught exception', async () => {
    installFakeOrivon()
    const fs = await import('../fs.js')
    const watcher = fs.watch('users', { persistent: false })
    watcher.on('close', thrower('close listener threw'))
    const capture = await capturing(() => { watcher.close() })
    expectUncaught(capture, ['close listener threw'])
  })
})
