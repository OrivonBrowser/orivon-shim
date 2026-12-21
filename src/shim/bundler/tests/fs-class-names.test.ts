// The classes `fs` hands an app keep Node's names in a bundle built through the plugin, which does not ask esbuild to keep
// names: a class whose body names itself (`NodeFileHandle.open` inside `NodeFileHandle`) comes out as
// `var NodeFileHandle = class _NodeFileHandle`, so what `constructor.name` and `inspect` print for an instance read
// `_NodeFileHandle`. One program is bundled plain and minified, imported in this process over `orivon.fs` on a real
// temporary folder, and its answers compared with Node's own `fs` run beside it.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const PROGRAM = String.raw`
import fs from 'fs'
const real = process.getBuiltinModule('node:fs')
const util = process.getBuiltinModule('node:util')

/** What an app can read of each class an instance of one is handed from: its name, and what inspect prints it as. */
export async function names (api, folder) {
  const file = folder + '/probe.txt'
  const handle = await api.promises.open(file)
  const out = { fileHandle: [handle.constructor.name, util.inspect(handle).split(' ')[0]] }
  await handle.close()
  const watcher = api.watch(file)
  out.watcher = watcher.constructor.name
  watcher.close()
  const dir = await api.promises.opendir(folder)
  out.dir = dir.constructor.name
  await dir.close()
  out.dirent = (await api.promises.readdir(folder, { withFileTypes: true }))[0].constructor.name
  out.stats = (await api.promises.stat(file)).constructor.name
  const read = api.createReadStream(file)
  out.readStream = read.constructor.name
  read.destroy()
  const write = api.createWriteStream(file, { flags: 'a' })
  out.writeStream = write.constructor.name
  write.destroy()
  // And the classes the module exports itself, by the names Node's module lists them under.
  out.exported = JSON.stringify(Object.fromEntries(Object.keys(real).filter((key) => /^[A-Z]/.test(key) && typeof real[key] === 'function').sort().map((key) => [key, api[key]?.name])))
  return out
}
export const shim = (folder) => names(fs, folder)
export const node = (folder) => names(real, folder)
`

type Names = Record<string, string | string[]>
type Program = { shim: (folder: string) => Promise<Names>, node: (folder: string) => Promise<Names> }

let dir = ''
let disk: RealDiskFs
const programs = new Map<boolean, Program>()

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-fs-names-'))
  disk = await createRealDiskFs()
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  for (const minify of [false, true]) {
    const built = await esbuild.build({
      entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', minify,
      plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))]
    })
    const bundle = join(dir, `bundle-${String(minify)}.mjs`)
    writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
    programs.set(minify, await import(/* @vite-ignore */ pathToFileURL(bundle).href) as Program)
  }
}, 120_000)

afterEach(() => { delete (globalThis as { orivon?: Orivon }).orivon })

afterAll(async () => {
  await disk.cleanup()
  rmSync(dir, { recursive: true, force: true })
})

describe.each([false, true])('fs in a bundle built through the plugin (minified: %s)', (minify) => {
  it('hands an app the classes of Node\'s `fs` under the names Node gives them', async () => {
    ;(globalThis as { orivon?: Orivon }).orivon = disk.orivon
    const program = programs.get(minify)
    if (program === undefined) throw new Error('the program was not built')
    // The shim's `fs` is confined to the folder `orivon.fs` stands on, and Node's reads the same folder by its path.
    await disk.orivon.fs.mkdir('sub', { recursive: true })
    await disk.orivon.fs.writeFile('sub/probe.txt', new TextEncoder().encode('probe'))
    const real = await program.node(join(disk.root, 'sub'))
    const shim = await program.shim('sub')
    expect(shim.fileHandle).toEqual(['FileHandle', 'FileHandle'])
    expect(real.fileHandle).toEqual(['FileHandle', 'FileHandle'])
    expect(JSON.parse(real.exported as string)).toMatchObject({ Dir: 'Dir', Dirent: 'Dirent', ReadStream: 'ReadStream', Stats: 'deprecated', WriteStream: 'WriteStream' })
    expect(shim).toEqual({ ...real, dir: 'Dir', dirent: 'Dirent', stats: 'Stats', watcher: 'FSWatcher', readStream: 'ReadStream', writeStream: 'WriteStream' })
  }, 60_000)
})
