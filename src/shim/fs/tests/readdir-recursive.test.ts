// Reference: Node on Linux.
// `readdir` with `recursive`, in its three forms, run beside Node 24.11.1 over one tree with a link to a folder: the same
// names, kinds and parents in the same order, the same refusals, over a real directory (tests/support/real-disk-fs.ts).

import nodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')

let disk: RealDiskFs
let shim: Fs
let nodeFolder: string

beforeEach(async () => {
  disk = await createRealDiskFs()
  ;(globalThis as GlobalWithOrivon).orivon = { ...disk.orivon, [SYNCHRONOUS]: { fs: disk.syncFs } } as unknown as Orivon
  shim = await import('../fs.js')
  nodeFolder = nodeFs.mkdtempSync(join(tmpdir(), 'orivon-rec-'))
  for (const fs of [onNode(), shim]) {
    for (const folder of ['d/b/y', 'd/a/x']) fs.mkdirSync(folder, { recursive: true })
    for (const file of ['d/a/1', 'd/a/x/2', 'd/b/3', 'd/b/y/4', 'd/0', 'd/z']) fs.writeFileSync(file, '')
    fs.symlinkSync('a', 'd/l')
  }
})

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk.cleanup()
  nodeFs.rmSync(nodeFolder, { recursive: true, force: true })
})

/** Node's own fs with relative paths read from its folder, so both sides are asked with the same arguments. */
function onNode (): Fs {
  const at = (path: string): string => path === '' ? path : (path.startsWith('./') ? `${nodeFolder}/${path.slice(2)}` : `${nodeFolder}/${path}`)
  const wrap = <T extends (...args: never[]) => unknown>(run: T): T => ((path: string, ...rest: unknown[]) => (run as unknown as (...a: unknown[]) => unknown)(at(path), ...rest)) as unknown as T
  return {
    mkdirSync: wrap(nodeFs.mkdirSync), writeFileSync: wrap(nodeFs.writeFileSync),
    symlinkSync: (target: string, path: string) => { nodeFs.symlinkSync(target, at(path)) },
    readdirSync: wrap(nodeFs.readdirSync), readdir: wrap(nodeFs.readdir),
    promises: { readdir: wrap(nodeFs.promises.readdir) }
  } as unknown as Fs
}

type Listed = string | Uint8Array | { name: string | Uint8Array, parentPath: string, isDirectory: () => boolean, isSymbolicLink: () => boolean }

function shown (entries: readonly Listed[], folder: string): string[] {
  return entries.map((entry) => typeof entry === 'object' && 'name' in entry
    ? `${String(entry.parentPath).replace(`${folder}/`, '')}|${String(entry.name)}|${entry.isSymbolicLink() ? 'l' : entry.isDirectory() ? 'd' : 'f'}`
    : String(entry))
}

const FORMS = {
  sync: async (fs: Fs, path: string, options: object) => fs.readdirSync(path, options as never) as unknown as Listed[],
  callback: async (fs: Fs, path: string, options: object) => await new Promise<Listed[]>((resolve, reject) => {
    ;(fs.readdir as unknown as (p: string, o: object, c: (e: Error | null, r: Listed[]) => void) => void)(path, options, (error, result) => { if (error === null) resolve(result); else reject(error) })
  }),
  promise: async (fs: Fs, path: string, options: object) => await fs.promises.readdir(path, options as never) as unknown as Listed[]
}

async function answer (run: () => Promise<Listed[]>, folder: string): Promise<unknown> {
  try {
    return shown(await run(), folder)
  } catch (error) {
    const raised = error as Error & { code?: string }
    return `${raised.code ?? raised.name} ${raised.message.replaceAll(`${folder}/`, '')}`
  }
}

const CASES: Array<[string, string, object]> = [
  ['names', 'd', { recursive: true }],
  ['names of a folder written ./d/', './d/', { recursive: true }],
  ['Dirents', 'd', { recursive: true, withFileTypes: true }],
  ['hex names, which name no folder', 'd', { recursive: true, encoding: 'hex' }],
  ['a path that is not there', 'nope', { recursive: true }],
  ['a file', 'd/z', { recursive: true }],
  ['recursive: null', 'd', { recursive: null }],
  ['buffer names, which the join refuses', 'd', { recursive: true, encoding: 'buffer' }],
  ['one level in hex', 'd', { encoding: 'hex' }],
  ['one level of Dirents in hex', 'd', { encoding: 'hex', withFileTypes: true }]
]

describe('readdir with recursive, beside Node', () => {
  for (const [form, run] of Object.entries(FORMS)) {
    for (const [name, path, options] of CASES) {
      // Node's callback form throws the join's TypeError where no caller can catch it; the shim hands it to the callback.
      if (form === 'callback' && name.startsWith('buffer')) continue
      it(`${form}: ${name}`, async () => {
        const node = await answer(async () => await run(onNode(), path, options), nodeFolder)
        const ours = await answer(async () => await run(shim, path, options), '/orivon/app')
        expect(ours).toEqual(node)
      })
    }
  }

  it('checks that recursive is a boolean in the callback and sync forms, and not in the promise form', async () => {
    for (const form of ['sync', 'callback'] as const) {
      await expect(async () => await FORMS[form](shim, 'd', { recursive: 1 })).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "options.recursive" property must be of type boolean. Received type number (1)' })
    }
    expect(await FORMS.promise(shim, 'd', { recursive: 1 })).toEqual(await FORMS.promise(onNode(), 'd', { recursive: 1 }))
  })
})
