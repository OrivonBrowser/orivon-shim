// The mode an app asks a new file or folder to have is the one `stat` answers, also where the system under the browser made
// it with another: a umask of 0o002 leaves a file 0o664 on the disk where 0o644 was asked.

import { afterEach, describe, expect, it } from 'vitest'
import { loadShim, unloadShim, type ShimOnDisk } from './support/shim-on-disk.js'

afterEach(unloadShim)

type Stat = { isDirectory: boolean, mode?: number }
type Files = Record<string, (...args: never[]) => unknown>

/** The shim's `fs` over a disk that keeps a umask of 0o002 and says so in `stat`. */
async function onDisk (): Promise<ShimOnDisk> {
  const loaded = await loadShim('worker')
  const orivon = (globalThis as unknown as { orivon: Record<symbol, { fs: Files }> & { fs: Files } }).orivon
  const said = (stat: Stat): Stat => ({ ...stat, mode: stat.isDirectory ? 0o775 : 0o664 })
  const { stat, open } = orivon.fs as unknown as { stat: (path: string) => Promise<Stat>, open: (path: string, flags: string) => Promise<{ stat: () => Promise<Stat> }> }
  orivon.fs.stat = (async (path: string) => said(await stat(path))) as never
  orivon.fs.open = (async (path: string, flags: string) => {
    const handle = await open(path, flags)
    return { ...handle, stat: async () => said(await handle.stat()) }
  }) as never
  const twin = orivon[Symbol.for('orivon.synchronous')]!.fs
  const sync = twin as unknown as { stat: (path: string) => Stat, open: (path: string, flags: string) => { stat: () => Stat } }
  const [statSync, openSync] = [sync.stat, sync.open]
  sync.stat = (path) => said(statSync(path))
  sync.open = (path, flags) => {
    const file = openSync(path, flags)
    return { ...file, stat: () => said(file.stat()) }
  }
  return loaded
}

type Fs = ShimOnDisk['fs']

const FILES: Array<[string, (fs: Fs, mode: number) => unknown]> = [
  ['writeFile', async (fs, mode) => { await fs.promises.writeFile('f', 'x', { mode }) }],
  ['writeFileSync', (fs, mode) => { fs.writeFileSync('f', 'x', { mode }) }],
  ['open', async (fs, mode) => { await (await fs.promises.open('f', 'w', mode)).close() }],
  ['openSync', (fs, mode) => { fs.closeSync(fs.openSync('f', 'w', mode)) }],
  ['copyFile', async (fs, mode) => { await fs.promises.writeFile('from', 'x'); await fs.promises.chmod('from', mode); await fs.promises.copyFile('from', 'f') }],
  ['copyFileSync', (fs, mode) => { fs.writeFileSync('from', 'x'); fs.chmodSync('from', mode); fs.copyFileSync('from', 'f') }]
]

const FOLDERS: Array<[string, (fs: Fs, mode: number) => unknown]> = [
  ['mkdir', async (fs, mode) => { await fs.promises.mkdir('d', { mode }) }],
  ['mkdirSync', (fs, mode) => { fs.mkdirSync('d', { mode }) }]
]

describe('a mode asked for, on a disk that made another', () => {
  it.each(FILES)('%s answers it for a file', async (_name, make) => {
    const { fs } = await onDisk()
    await make(fs, 0o644)
    expect((await fs.promises.stat('f')).mode & 0o7777).toBe(0o644)
  })

  it.each(FOLDERS)('%s answers it for a folder', async (_name, make) => {
    const { fs } = await onDisk()
    await make(fs, 0o755)
    expect((await fs.promises.stat('d')).mode & 0o7777).toBe(0o755)
  })
})
