// A Worker stand-in for an Electron utility process: it runs the Worker's half (../../utility-runtime.ts) in the
// test's own process, as in-process-worker.ts does for a forked child. A script of the site is a function given the
// Worker's scope: a classic script runs to its end, a module answers its namespace. Messages keep their order, and
// each hops a microtask, as they would cross a thread.

import type { ParentChannel } from '../../../worker/parent.js'
import type { FromWorker, ToWorker } from '../../../worker/protocol.js'
import { type UtilityProcessStart, type UtilityScope, runUtility } from '../../utility-runtime.js'

/** What the site serves, by URL. */
export const scripts = new Map<string, (scope: UtilityScope) => unknown>()

/** Worker scripts the site does not serve: a Worker made from one reports an error and runs nothing. */
export const unavailable = new Set<string>()

/** Worker scripts the engine refuses before they run: a Worker made from one reports an error with no message, as a module Worker's does. */
export const refused = new Set<string>()

export const utilityWorkers: InProcessUtilityWorker[] = []

export class InProcessUtilityWorker {
  onmessage: ((event: { data: FromWorker }) => void) | null = null
  onerror: ((event: { preventDefault: () => void, message?: string }) => void) | null = null
  terminated = false
  readonly url: string
  readonly options: { type: 'classic' | 'module', name: string }
  readonly scope: UtilityScope
  readonly #handlers: Array<(message: ToWorker) => void> = []

  constructor (url: string, options: { type: 'classic' | 'module', name: string }) {
    this.url = url
    this.options = options
    this.scope = Object.assign(new EventTarget(), { close: () => { this.terminated = true } }) as unknown as UtilityScope
    utilityWorkers.push(this)
    if (unavailable.has(url)) queueMicrotask(() => { this.onerror?.({ preventDefault: () => {}, message: `the script at '${url}' failed to load` }) })
    if (refused.has(url)) queueMicrotask(() => { this.onerror?.({ preventDefault: () => {} }) })
  }

  postMessage (message: ToWorker | UtilityProcessStart): void {
    queueMicrotask(() => {
      if (this.terminated || unavailable.has(this.url) || refused.has(this.url)) return
      if (message.type === 'utility') {
        void runUtility(message, this.#parent(), this.scope, { classic: (url) => { this.#run(url) }, module: async (url) => await this.#run(url) })
      } else for (const handler of this.#handlers) handler(message)
    })
  }

  terminate (): void { this.terminated = true }

  #run (url: string): unknown {
    const script = scripts.get(url)
    if (script === undefined) throw new Error(`NetworkError: the site has no script at '${url}'`)
    return script(this.scope)
  }

  #parent (): ParentChannel {
    return {
      // What the Worker posted before it closed still arrives, as it does from a real one; nothing does once the page has terminated it.
      post: (message) => {
        const open = !this.terminated
        queueMicrotask(() => { if (open) this.onmessage?.({ data: message }) })
      },
      onMessage: (handler) => { this.#handlers.push(handler) }
    }
  }
}
