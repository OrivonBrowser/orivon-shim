// @seald-io/nedb's Node storage layer, unmodified, bundled as a built Electron main is bundled: esbuild for the Node
// platform with the shim's own plugin, so every module nedb requires (fs, path, stream, util, events, crypto, timers,
// buffer) is the shim's, with the `browser` field of each package the shim stands on applied. nedb writes a database
// through `Readable.from(lines)` every time it loads one, so this is where the page's stream meets it.
// nedb-storage.test.ts beside it runs the same layer with only `fs` from the shim and Node's own `stream`.
//
// The bundle is written to a temporary folder and imported by Node's own loader, in this process, with `orivon.fs`
// over a real temporary directory (support/real-disk-fs.ts). ORIVON_NEDB_DIR names nedb (support/nedb-location.ts).

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild, { type Metafile } from 'esbuild'
import { afterEach, describe, expect, it } from 'vitest'
import type { Orivon } from '../../contracts/capability-api.js'
import { orivonShimPlugin } from '../bundler/esbuild-plugin.js'
import { NEDB_DATASTORE, nedbAvailable, type DatastoreCtor } from './support/nedb-location.js'
import { createRealDiskFs } from './support/real-disk-fs.js'

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url))

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
})

/** nedb bundled against the shim, imported; and what the bundle was made of. */
async function bundledNedb (): Promise<{ Datastore: DatastoreCtor, metafile: Metafile, cleanup: () => Promise<void> }> {
  const built = await esbuild.build({
    stdin: { contents: `export { default as Datastore } from ${JSON.stringify(NEDB_DATASTORE)}\n`, resolveDir: REPO_ROOT, sourcefile: 'nedb-entry.js', loader: 'js' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'es2022',
    write: false,
    metafile: true,
    absWorkingDir: REPO_ROOT,
    plugins: [orivonShimPlugin()],
    logLevel: 'silent'
  })
  const dir = await mkdtemp(join(tmpdir(), 'orivon-nedb-bundle-'))
  const file = join(dir, 'nedb.mjs')
  await writeFile(file, built.outputFiles[0]?.text ?? '')
  const { Datastore } = await import(/* @vite-ignore */ pathToFileURL(file).href) as { Datastore: DatastoreCtor }
  return { Datastore, metafile: built.metafile, cleanup: async () => { await rm(dir, { recursive: true, force: true }) } }
}

const inputs = (metafile: Metafile): string[] => Object.keys(metafile.inputs)

describe.skipIf(!nedbAvailable())("@seald-io/nedb's Node storage layer, bundled with every module it requires from the shim", () => {
  it('takes stream, fs and the rest from the shim and the stream packages\' browser files, and nothing from Node', async () => {
    const { metafile, cleanup } = await bundledNedb()
    try {
      const files = inputs(metafile)
      for (const shimModule of ['fs/fs.ts', 'polyfills/stream.ts', 'polyfills/path.ts', 'polyfills/util.ts', 'polyfills/crypto.ts', 'polyfills/timers.ts', 'polyfills/buffer.ts']) {
        expect(files.some((file) => file.endsWith(`src/shim/${shimModule}`)), shimModule).toBe(true)
      }
      expect(files.some((file) => /stream-browserify[\\/]index\.js$/.test(file))).toBe(true)
      expect(files.some((file) => /readable-stream[\\/]lib[\\/]internal[\\/]streams[\\/]from-browser\.js$/.test(file))).toBe(true)
      const external = Object.values(metafile.outputs).flatMap((output) => output.imports.filter((entry) => entry.external).map((entry) => entry.path))
      expect(external).toEqual([])
    } finally {
      await cleanup()
    }
  }, 60_000)

  it('loads a database, writes two lines, compacts, and loads them again from the file', async () => {
    const disk = await createRealDiskFs()
    ;(globalThis as GlobalWithOrivon).orivon = disk.orivon
    const { Datastore, cleanup } = await bundledNedb()
    try {
      // Loading persists the (empty) database: nedb's writeFileLinesAsync, over Readable.from.
      const db = new Datastore({ filename: 'settings.db', autoload: false })
      await db.loadDatabaseAsync()
      expect(await disk.existsOnDisk('settings.db')).toBe(true)

      await db.insertAsync({ setting: 'theme', value: 'dark' })
      await db.insertAsync({ setting: 'volume', value: 50 })
      await db.updateAsync({ setting: 'theme' }, { $set: { value: 'light' } }, {})
      expect((await disk.readRealFile('settings.db')).split('\n').filter((line) => line !== '')).toHaveLength(3)

      await db.compactDatafileAsync()
      const compacted = (await disk.readRealFile('settings.db')).split('\n').filter((line) => line !== '')
      expect(compacted).toHaveLength(2)
      const docs = compacted.map((line) => JSON.parse(line) as Record<string, unknown>)
      expect(docs).toContainEqual(expect.objectContaining({ setting: 'theme', value: 'light' }))
      expect(docs).toContainEqual(expect.objectContaining({ setting: 'volume', value: 50 }))

      const reloaded = new Datastore({ filename: 'settings.db', autoload: false })
      await reloaded.loadDatabaseAsync()
      const found = await reloaded.findAsync({})
      expect(found).toHaveLength(2)
      expect(found).toContainEqual(expect.objectContaining({ setting: 'theme', value: 'light' }))
      expect(found).toContainEqual(expect.objectContaining({ setting: 'volume', value: 50 }))
    } finally {
      await cleanup()
      await disk.cleanup()
    }
  }, 60_000)
})
