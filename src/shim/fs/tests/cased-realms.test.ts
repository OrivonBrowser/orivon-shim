// The page, a Worker it serves and another tab on one disk that folds case, all at once: what one of them did to a name is
// known to the next that asks, and of two names that meet neither is lost.

import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import esbuild from 'esbuild'
import { afterEach, expect, it, vi } from 'vitest'
import { foldingDisk, type FoldingDisk } from '../../tests/support/folding-disk.js'
import { serveOrivon } from '../../worker/orivon-server.js'

let disk: FoldingDisk
afterEach(() => { vi.unstubAllGlobals(); disk.remove() })

it.each([['windows', 'Win32'], ['macos', 'MacIntel']] as const)('on a disk of %s', async (kind, platform) => {
  const { outputFiles: [bundle] } = await esbuild.build({
    entryPoints: [join(import.meta.dirname, 'support', 'cased-realm-entry.ts')],
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent', external: ['esbuild']
  })
  disk = foldingDisk(kind)
  vi.resetModules()
  vi.stubGlobal('navigator', { platform, locks: navigator.locks })
  vi.stubGlobal('orivon', disk.orivon)
  const fs = await import('../fs.js')
  fs.mkdirSync('d/race', { recursive: true })
  fs.writeFileSync('d/tab', 'tab')
  const turns = new Int32Array(new SharedArrayBuffer(4))
  const over = (turn: number): void => { Atomics.store(turns, 0, turn); Atomics.notify(turns, 0) }
  const at = async (turn: number): Promise<void> => { await vi.waitFor(() => { expect(Atomics.load(turns, 0)).toBeGreaterThanOrEqual(turn) }, { timeout: 20_000, interval: 2 }) }

  const { port1, port2 } = new MessageChannel()
  const server = serveOrivon(port1 as unknown as globalThis.MessagePort, disk.orivon)
  const realm = (me: number, port?: unknown): { worker: Worker, said: Promise<unknown> } => {
    const worker = new Worker((bundle as { text: string }).text, { eval: true, workerData: { me, port, root: disk.root, platform, kind, turns }, transferList: port === undefined ? [] : [port as never] })
    return { worker, said: new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject) }) }
  }
  const own = realm(1, port2)
  const tab = realm(2)
  try {
    over(1)
    await at(2)
    expect(fs.readFileSync('d/name', 'utf8')).toBe('one')
    fs.renameSync('d/name', 'd/Name')
    over(3)
    await at(4)
    expect([fs.readFileSync('d/Name', 'utf8'), fs.readFileSync('d/name', 'utf8')]).toEqual(['one', 'two'])
    expect(fs.existsSync('d/tab')).toBe(true)
    over(5)
    expect(await own.said).toEqual([true, false, false, true])
    expect(await tab.said).toEqual([])
    // Told on the channel: well before the two seconds after which a folder's date is asked.
    await vi.waitFor(() => { expect([fs.existsSync('d/tab'), fs.existsSync('d/Tab')]).toEqual([false, true]) }, { timeout: 900, interval: 5 })
    const names = fs.readdirSync('d/race') as string[]
    expect(names).toHaveLength(120)
    for (const name of names) expect(fs.readFileSync(`d/race/${name}`, 'utf8')).toBe(`${name.startsWith('n') ? '1' : '2'} ${name.slice(1)}`)
    expect(readdirSync(join(disk.root, 'd/race'))).toHaveLength(120)
  } finally {
    await Promise.all([own.worker.terminate(), tab.worker.terminate()])
    await server.dispose()
  }
}, 60_000)
