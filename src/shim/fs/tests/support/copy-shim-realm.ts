// copy-scenarios.ts's `Realm` over the shim's `fs`, working in a real folder that stands for the app's files, with the
// synchronous twin of that folder installed so `cpSync` and `copyFileSync` run.

import { vi } from 'vitest'
import type { Orivon } from '../../../../contracts/capability-api.js'
import { createRealDiskFs } from '../../../tests/support/real-disk-fs.js'
import { VIRTUAL_ROOT } from '../../../virtual-root.js'
import type { Realm } from './copy-scenarios.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const SYNCHRONOUS = Symbol.for('orivon.synchronous')

export interface ShimRealm extends Realm {
  readonly fs: typeof import('../../fs.js')
  readonly disk: Awaited<ReturnType<typeof createRealDiskFs>>
  cleanup (): Promise<void>
}

/** Call once per test, after `vi.resetModules()`: every module the realm imports is then new, with no link and no time held over from another test. */
export async function createShimRealm (): Promise<ShimRealm> {
  const disk = await createRealDiskFs()
  ;(disk.orivon as unknown as Record<symbol, unknown>)[SYNCHRONOUS] = { fs: disk.syncFs }
  ;(globalThis as GlobalWithOrivon).orivon = disk.orivon
  const fs = await import('../../fs.js')
  const { promises } = fs
  const at = <T>(path: T): T => typeof path === 'string' ? `${VIRTUAL_ROOT}/${path}` as T : path instanceof Uint8Array ? Buffer.from(`${VIRTUAL_ROOT}/${Buffer.from(path).toString()}`) as T : path
  const plain = (text: string): string => text.split(VIRTUAL_ROOT).join('<root>')

  async function walk (folder: string, withTimes: boolean, out: string[]): Promise<void> {
    for (const name of [...await promises.readdir(folder)].sort()) {
      const path = `${folder}/${name}`
      const stat = await promises.lstat(path)
      if (stat.isSymbolicLink()) out.push(`${path} link -> ${plain(String(await promises.readlink(path)))}`)
      else if (stat.isDirectory()) {
        out.push(`${path} dir`)
        await walk(path, withTimes, out)
      } else {
        out.push(`${path} file ${JSON.stringify(await promises.readFile(path, 'utf8'))}${withTimes ? ` mtime=${Math.floor(stat.mtimeMs / 1000)}` : ''}`)
      }
    }
  }

  return {
    fs,
    disk,
    plain,
    write: async (path, text) => {
      await promises.mkdir(path.split('/').slice(0, -1).join('/'), { recursive: true })
      await promises.writeFile(path, text)
    },
    mkdir: async (path) => { await promises.mkdir(path, { recursive: true }) },
    symlink: async (target, path) => {
      await promises.mkdir(path.split('/').slice(0, -1).join('/'), { recursive: true })
      await promises.symlink(target, path)
    },
    utimes: async (path, atime, mtime) => { await promises.utimes(path, atime, mtime) },
    cp: async (how, src, dest, options) => {
      if (how === 'sync') fs.cpSync(at(src), at(dest), options as never)
      else await promises.cp(at(src), at(dest), options as never)
    },
    copyFile: async (how, src, dest, mode) => {
      if (how === 'sync') fs.copyFileSync(at(src), at(dest), mode as number)
      else await promises.copyFile(at(src), at(dest), mode as number)
    },
    snapshot: async (withTimes) => {
      const out: string[] = []
      if (await promises.stat('w').then(() => true, () => false)) await walk('w', withTimes, out)
      return out
    },
    cleanup: async () => {
      delete (globalThis as GlobalWithOrivon).orivon
      vi.resetModules()
      await disk.cleanup()
    }
  }
}
