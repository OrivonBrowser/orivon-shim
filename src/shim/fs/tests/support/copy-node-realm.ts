// copy-scenarios.ts's `Realm` over Node's own `fs`, in a folder of its own: what the shim's copies are held to.

import { Buffer } from 'node:buffer'
import * as fs from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Realm } from './copy-scenarios.js'

export interface NodeRealm extends Realm {
  readonly root: string
  cleanup (): Promise<void>
}

export async function createNodeRealm (): Promise<NodeRealm> {
  const root = await mkdtemp(join(tmpdir(), 'orivon-copy-node-'))
  const at = <T>(path: T): T => {
    if (typeof path === 'string') return `${root}/${path}` as T
    if (path instanceof Uint8Array) return Buffer.from(`${root}/${Buffer.from(path).toString()}`) as T
    return path
  }
  const plain = (text: string): string => text.split(root).join('<root>').split('/orivon/app').join('<root>')

  async function walk (folder: string, withTimes: boolean, out: string[]): Promise<void> {
    for (const name of (await readdir(join(root, folder))).sort()) {
      const path = `${folder}/${name}`
      const stat = fs.lstatSync(join(root, path))
      if (stat.isSymbolicLink()) out.push(`${path} link -> ${plain(fs.readlinkSync(join(root, path)))}`)
      else if (stat.isDirectory()) {
        out.push(`${path} dir`)
        await walk(path, withTimes, out)
      } else {
        out.push(`${path} file ${JSON.stringify(fs.readFileSync(join(root, path), 'utf8'))}${withTimes ? ` mtime=${Math.floor(stat.mtimeMs / 1000)}` : ''}`)
      }
    }
  }

  return {
    root,
    plain,
    write: async (path, text) => { fs.mkdirSync(join(root, path, '..'), { recursive: true }); fs.writeFileSync(join(root, path), text) },
    mkdir: async (path) => { fs.mkdirSync(join(root, path), { recursive: true }) },
    symlink: async (target, path) => { fs.mkdirSync(join(root, path, '..'), { recursive: true }); fs.symlinkSync(target.startsWith('/orivon/app') ? join(root, target.slice('/orivon/app'.length)) : target, join(root, path)) },
    utimes: async (path, atime, mtime) => { fs.utimesSync(join(root, path), atime, mtime) },
    cp: async (how, src, dest, options) => {
      if (how === 'sync') fs.cpSync(at(src), at(dest), options as fs.CopySyncOptions)
      else await fs.promises.cp(at(src), at(dest), options as fs.CopyOptions)
    },
    copyFile: async (how, src, dest, mode) => {
      if (how === 'sync') fs.copyFileSync(at(src), at(dest), mode as number)
      else await fs.promises.copyFile(at(src), at(dest), mode as number)
    },
    snapshot: async (withTimes) => {
      const out: string[] = []
      if (fs.existsSync(join(root, 'w'))) await walk('w', withTimes, out)
      return out
    },
    cleanup: async () => { await rm(root, { recursive: true, force: true }) }
  }
}
