// The programs the site serves beside its pages. What a path serves is asked once, since a site's files are fixed for a
// run. A server that answers every path with its front page serves no program there: only a module, a script and a
// native program (refused by name) count.

import { isNative, isScript, isWasm } from './format.js'
import { confined } from './files.js'
import { Recent } from './lru.js'

const MOST_REMEMBERED = 512

export interface ServedProgram {
  /** The path as the program writes it, with `.wasm` when that is what the site serves. */
  readonly path: string
  readonly bytes: Uint8Array
}

export class Served {
  readonly #fetch: (path: string) => Promise<Uint8Array | undefined>
  /** `null` where the site serves no program. */
  readonly #answers = new Recent<Promise<Uint8Array | null>>(MOST_REMEMBERED)

  constructor (fetch: (path: string) => Promise<Uint8Array | undefined>) {
    this.#fetch = fetch
  }

  /** What is served at `path`, or at `path` with `.wasm`. */
  async find (path: string): Promise<ServedProgram | undefined> {
    for (const name of path.endsWith('.wasm') ? [path] : [path, `${path}.wasm`]) {
      const bytes = await this.#at(name)
      if (bytes !== null) return { path: name, bytes }
    }
    return undefined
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
