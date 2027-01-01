// `orivon-shim/worklet/run` (`dist/worklet/run.js`): the file of the site that an audio worklet is given in place of a module made
// from text (`page.ts`). It registers one processor, which evaluates the text its node was made with, in the worklet's scope.
// A page that loads this file as a script of its own gets nothing: a page has no audio worklet scope.

import { compileModule } from './evaluate.js'
import { PROCESSOR, type TextAnswer, type TextOptions } from './protocol.js'

/** The scope of an audio worklet, which the page's types do not declare. */
interface WorkletScope {
  readonly AudioWorkletGlobalScope?: unknown
  readonly AudioWorkletProcessor: new () => { readonly port: MessagePort }
  readonly registerProcessor: (name: string, processor: unknown) => void
  readonly eval: (code: string) => unknown
}

const scope = globalThis as unknown as WorkletScope

if (typeof scope.AudioWorkletGlobalScope === 'function') {
  const evaluate = scope.eval
  scope.registerProcessor(PROCESSOR, class extends scope.AudioWorkletProcessor {
    constructor (options: { readonly processorOptions: TextOptions }) {
      super()
      const { text, address } = options.processorOptions
      const say = (answer: TextAnswer): void => { this.port.postMessage(answer) }
      let run: () => Promise<void>
      try { run = compileModule(text, address, evaluate) } catch (error) {
        const { name, message } = error as Error
        say({ ran: false, name, message })
        return
      }
      void run().catch((error: unknown) => { console.error(error) }).then(() => { say({ ran: true }) })
    }

    process (): boolean { return false }
  })
}
