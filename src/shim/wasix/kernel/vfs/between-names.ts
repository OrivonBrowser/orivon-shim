// A rename past an open file moves that file aside first where the system will not replace it (../../../fs/rename-over-open.ts): for a
// moment nothing has the name, which on Linux is never so. Whoever in the family looks for it then waits until the rename is over.

import type { WasiFs } from '../../../wasi/context.js'
import { isErrno } from './errno.js'
import { onWindows } from './system.js'

export class BetweenNames {
  readonly #paths = new Map<string, Promise<void>>()
  /** Rises with each rename of the kind, for a call that was on its way as one began. */
  #begun = 0

  has (path: string): boolean { return this.#paths.has(path) }

  /** Runs what leaves `path` with nothing at it for a moment. It must not look there through `over`, which waits for it. */
  readonly without = async (path: string, run: () => Promise<void>): Promise<void> => {
    this.#begun++
    const running = run()
    this.#paths.set(path, running.catch(() => {}).finally(() => { this.#paths.delete(path) }))
    await running
  }

  async #found<T> (path: string, run: () => Promise<T>): Promise<T> {
    for (;;) {
      for (let over = this.#paths.get(path); over !== undefined; over = this.#paths.get(path)) await over
      const begun = this.#begun
      try {
        return await run()
      } catch (error) {
        if (begun === this.#begun || !isErrno(error, 'ENOENT')) throw error
      }
    }
  }

  /** `fs` as the family sees it. Windows alone will not replace an open file. */
  over (fs: WasiFs): WasiFs {
    if (!onWindows()) return fs
    return {
      ...fs,
      stat: async (path) => await this.#found(path, async () => await fs.stat(path)),
      open: async (path, flags) => await this.#found(path, async () => await fs.open(path, flags)),
      rm: async (path, options) => { await this.#found(path, async () => { await fs.rm(path, options) }) }
    }
  }
}
