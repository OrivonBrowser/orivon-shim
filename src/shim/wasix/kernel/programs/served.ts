// The programs the site serves beside its pages. What a path serves is asked once, since a site's files are fixed for a
// run. A server that answers every path with its front page serves no program there: only a module, a script and a
// native program (refused by name) count.

import { resolve } from 'path/posix'
import type { KernelOptions, Process } from '../types.js'
import { packagedBytes, packagedName, packagedNames, packagedProgramFile } from './packaged.js'
import { isNative, isScript, isWasm } from './format.js'
import { confined } from './files.js'
import { Recent } from './lru.js'
import { LIMITS } from '../limits.js'
import { VIRTUAL_ROOT } from '../../../virtual-root.js'

const MOST_REMEMBERED = 512

export const DEFAULT_PATH = '/usr/local/bin:/bin:/usr/bin'

/** The PATH a process searches. */
export function searchPathOf (process: Process): string {
  const entry = process.env.findLast((variable) => variable.startsWith('PATH='))
  return entry === undefined ? DEFAULT_PATH : entry.slice('PATH='.length)
}

/** The folders of a `PATH`, each absolute: an empty one is the current folder. */
export function folders (searchPath: string, cwd: string): string[] {
  return searchPath.split(':', LIMITS.searchFolders).map((folder) => resolve(cwd, folder))
}

/**
 * Where a served program also looks like a file: the folders of the PATH the process started with, and the usual ones.
 * A shell keeps its own PATH to itself until it starts a program, so the usual folders count whatever it says.
 */
export function programFolders (process: Process): ReadonlySet<string> {
  return new Set([...folders(searchPathOf(process), process.cwd), ...folders(DEFAULT_PATH, '/')])
}

/** The same for a thread, which is told once: a folder of its PATH that goes with the working folder may be any of the app's. */
export function programFoldersAnywhere (process: Process): readonly string[] {
  return searchPathOf(process).split(':', LIMITS.searchFolders).every((folder) => folder.startsWith('/')) ? [...programFolders(process)] : [VIRTUAL_ROOT]
}

export interface ServedProgram {
  /** The path as the program writes it, with `.wasm` when that is what the site serves. */
  readonly path: string
  readonly bytes: Uint8Array
}

export class Served {
  readonly #fetch: (path: string) => Promise<Uint8Array | undefined>
  /** The paths that were found to serve a program, for a listing: a site cannot be asked what it serves. */
  readonly #seen = new Set<string>()
  /** `null` where the site serves no program. */
  readonly #answers = new Recent<Promise<Uint8Array | null>>(MOST_REMEMBERED)

  readonly #options: KernelOptions | undefined

  constructor (fetch: (path: string) => Promise<Uint8Array | undefined>, options?: KernelOptions) {
    this.#fetch = fetch
    this.#options = options
  }

  /**
   * The program this package carries for `path` (/bin and /usr/bin), asked only after the site's own were not there. A
   * program the site serves at its root under that name stands for it.
   */
  async packaged (path: string): Promise<ServedProgram | undefined> {
    const name = packagedName(path)
    if (name === undefined || this.#options === undefined) return undefined
    const own = await this.find(`/${name}`)
    if (own !== undefined) return { path, bytes: own.bytes }
    const bytes = await packagedBytes(this.#options, packagedProgramFile(name))
    return bytes === undefined ? undefined : { path, bytes }
  }

  /** The program the kernel was started with, which the site may serve packed alone: asked for again, it is these bytes. */
  keep (path: string, bytes: Uint8Array): void {
    this.#answers.set(confined(path), Promise.resolve(bytes))
  }

  /** What is served at `path`, or at `path` with `.wasm`. */
  async find (path: string): Promise<ServedProgram | undefined> {
    for (const name of path.endsWith('.wasm') ? [path] : [path, `${path}.wasm`]) {
      const bytes = await this.#at(name)
      if (bytes !== null) {
        if (this.#seen.size < MOST_REMEMBERED) this.#seen.add(path)
        return { path: name, bytes }
      }
    }
    return undefined
  }

  /** The names found so far in `folder`. */
  names (folder: string): string[] {
    const seen = [...this.#seen].filter((path) => resolve(path, '..') === folder).map((path) => path.slice(path.lastIndexOf('/') + 1))
    return [...new Set([...seen, ...this.#options?.packagedFile === undefined ? [] : packagedNames(folder)])]
  }

  async #at (path: string): Promise<Uint8Array | null> {
    const inside = confined(path)
    if (inside === '.') return null
    let answer = this.#answers.get(inside)
    if (answer === undefined) {
      answer = this.#fetch(`/${inside}`).then(
        (bytes) => bytes !== undefined && (isWasm(bytes) || isScript(bytes) || isNative(bytes)) ? bytes : null,
        () => {
          // A request that never reached the server says nothing about the site's files, so it is asked again.
          this.#answers.delete(inside)
          return null
        })
      this.#answers.set(inside, answer)
    }
    return await answer
  }
}
