// What is at the root of the site's files. orivon.fs refuses to list its own root, so where it does, the names are the
// ones this file system has made (a marker file each, in a folder of its own, so two realms never rewrite one list) and
// the ones it has met since it started. A broker that lists the root is asked first and is then the whole answer.

import type { WasiFs } from '../../../wasi/context.js'
import { isErrno } from './errno.js'
import { ask } from './host.js'

const MARKERS = '.orivon-shim-root'
/** The shim's own folders at the root: no program made them, so none sees them. */
const HIDDEN = /^\.orivon-shim-/

export class RootNames {
  readonly #fs: WasiFs
  readonly #met = new Set<string>()
  #listable: boolean | undefined

  constructor (fs: WasiFs) {
    this.#fs = fs
  }

  /** A top-level name that was seen to exist. */
  meet (key: string): void {
    if (key !== '.' && !key.includes('/') && !HIDDEN.test(key)) this.#met.add(key)
  }

  async made (key: string): Promise<void> {
    if (key === '.' || key.includes('/') || HIDDEN.test(key)) return
    this.#met.add(key)
    if (this.#listable === true) return
    try {
      await ask(async () => { await (await this.#fs.open(`${MARKERS}/${key}`, 'w')).close() })
    } catch (error) {
      if (!isErrno(error, 'ENOENT')) return
      await ask(async () => { await this.#fs.mkdir(MARKERS, { recursive: true }) })
      await ask(async () => { await (await this.#fs.open(`${MARKERS}/${key}`, 'w')).close() })
    }
  }

  async gone (key: string): Promise<void> {
    if (key === '.' || key.includes('/')) return
    this.#met.delete(key)
    if (this.#listable === true) return
    await ask(async () => { await this.#fs.rm(`${MARKERS}/${key}`) }).catch(() => {})
  }

  /** The names to list; one of them may be gone by now, so the caller looks at each. */
  async list (): Promise<string[]> {
    if (this.#listable !== false) {
      try {
        const names = await ask(async () => await this.#fs.readdir('.'))
        this.#listable = true
        return names.filter((name) => !HIDDEN.test(name))
      } catch (error) {
        if (!isErrno(error, 'EACCES')) throw error
        this.#listable = false
      }
    }
    const marked = await ask(async () => await this.#fs.readdir(MARKERS)).catch((error: unknown) => {
      if (isErrno(error, 'ENOENT')) return [] as string[]
      throw error
    })
    return [...new Set([...marked, ...this.#met])].sort()
  }
}
