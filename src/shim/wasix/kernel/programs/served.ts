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

/** Where the program a page starts by a bare name is a file of that name. */
const OWN_FOLDER = '/usr/bin'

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
  /** What the kernel was started with, which the site may not have at that path: never forgotten, however many names are asked for. */
  readonly #kept = new Map<string, Uint8Array>()

  /** The same by folder, a path being its place in the site's files: a program that runs is a file in a folder, as those who look beside it expect. */
  readonly #within = new Map<string, Set<string>>()
  /** Those found by a name that leaves out their `.wasm`, by the whole one. */
  readonly #whole = new Set<string>()
  /** The name the page gave the program it started, as the path a program that starts itself by it looks at, and where that program is. */
  #named: { readonly at: string, readonly program: ServedProgram } | undefined
  /** Told of each program found, and of those found before it was set. */
  #told: (key: string) => void = () => {}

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
    this.#kept.set(confined(path), bytes)
    this.#place(confined(path))
  }

  /**
   * `argv0` finds the program at `path`, wherever the site keeps it: by PATH, as a shell on Linux found it, or as the path it
   * is. Programs start themselves again by it, and look for it to say where they are.
   */
  name (argv0 = '', cwd: string, path: string, bytes: Uint8Array): void {
    const at = resolve(argv0.includes('/') ? cwd : OWN_FOLDER, argv0)
    if (argv0 === '' || at === path || confined(at) === '.') return
    this.#named = { at, program: { path, bytes } }
    this.#place(confined(at))
  }

  /** `key` is where a program is, by which the folders above it are there too. */
  #place (key: string): void {
    if (this.#within.size >= MOST_REMEMBERED || this.has(key)) return
    for (let at = key; at !== '.';) {
      const slash = at.lastIndexOf('/')
      const folder = slash === -1 ? '.' : at.slice(0, slash)
      const names = this.#within.get(folder)
      if (names === undefined) this.#within.set(folder, new Set([at.slice(slash + 1)]))
      else names.add(at.slice(slash + 1))
      at = folder
    }
    this.#told(key)
  }

  /** Whether a program was found at `key`, or below it. */
  has (key: string): boolean {
    if (this.#whole.has(key)) return true
    const slash = key.lastIndexOf('/')
    return this.#within.get(slash === -1 ? '.' : key.slice(0, slash))?.has(key.slice(slash + 1)) === true
  }

  /** Whether `key` is a folder that a program was found in. */
  isFolder (key: string): boolean { return key !== '.' && this.#within.has(key) }

  /** What was found in the folder at `key`: programs, and folders on the way to one. */
  inside (key: string): readonly string[] { return [...this.#within.get(key) ?? []] }

  onFound (told: (key: string) => void): void {
    this.#told = told
    for (const [folder, names] of this.#within) {
      for (const name of names) {
        const key = folder === '.' ? name : `${folder}/${name}`
        if (!this.#within.has(key)) told(key)
      }
    }
  }

  /** What is served at `path`, or at `path` with `.wasm`. */
  async find (path: string): Promise<ServedProgram | undefined> {
    if (path === this.#named?.at) return this.#named.program
    for (const name of path.endsWith('.wasm') ? [path] : [path, `${path}.wasm`]) {
      const bytes = await this.#at(name)
      if (bytes !== null) {
        if (this.#seen.size < MOST_REMEMBERED) this.#seen.add(path)
        this.#place(confined(path))
        // It is started as the file it is, which a listing names once.
        if (name !== path && this.#whole.size < MOST_REMEMBERED) this.#whole.add(confined(name))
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
    const kept = this.#kept.get(inside)
    if (kept !== undefined) return kept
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
