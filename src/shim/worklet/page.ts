// `audioWorklet.addModule` of a module an app makes from text: `addModule(URL.createObjectURL(new Blob([code])))`. A Web3site's
// policy runs no script of a `blob:` address, and lets the site's own code evaluate text. So the worklet is given one file of the
// site (`run.ts`), and that file evaluates the text in the worklet, where the browser would have run it.
//
// Who may use it: an extension's content script shares the page's document and origin, and none of its objects. Only a `blob:`
// that `URL.createObjectURL` answered in this realm is known here, and only a call of `addModule` made in this realm is acted on.
// What a worklet runs reaches no page: its scope has no window, document, network, storage or `orivon`. A `<script>` and an
// `import()` of a text would run in the page itself, and are left refused.

import { PROCESSOR, type TextAnswer, type TextOptions } from './protocol.js'

/** The page's realm, as much of it as is read here. */
export interface WorkletRealm {
  readonly URL: typeof URL
  readonly Blob: typeof Blob
  readonly DOMException: typeof DOMException
  readonly SyntaxError: typeof SyntaxError
  readonly BaseAudioContext?: typeof BaseAudioContext | undefined
  readonly AudioWorkletNode?: typeof AudioWorkletNode | undefined
  readonly Worklet?: typeof Worklet | undefined
}

const INSTALLED = Symbol.for('orivon.worklet-text')

/** Lets `realm`'s audio worklets load a module made from text there, through `file`, the address of `run.ts` on the site. Once a realm. */
export function installWorkletText (realm: WorkletRealm, file: string): void {
  const { URL: PageURL, Blob: PageBlob, BaseAudioContext: Context, AudioWorkletNode: Node, Worklet: PageWorklet } = realm
  if (Context === undefined || Node === undefined || PageWorklet === undefined || Object.hasOwn(PageWorklet.prototype, INSTALLED)) return
  const contextOf = Object.getOwnPropertyDescriptor(Context.prototype, 'audioWorklet')
  const readContext = contextOf?.get
  const add = PageWorklet.prototype.addModule
  if (readContext === undefined || typeof add !== 'function') return
  // orivon:locked-global -- a mark under a symbol of the shim's own, which no page reads
  Object.defineProperty(PageWorklet.prototype, INSTALLED, { value: true })

  /** Each address made here for a `Blob`, until the app takes it back. */
  const made = new Map<string, Blob>()
  const contexts = new WeakMap<object, BaseAudioContext>()
  /** What each worklet was given by address, for an address is run once however often it is added. */
  const ran = new WeakMap<object, Map<string, Promise<void>>>()
  /** The nodes whose answer has not come: nothing else holds one. */
  const waiting = new Set<AudioWorkletNode>()

  const { createObjectURL: create, revokeObjectURL: revoke } = PageURL
  // orivon:locked-global -- the page's own `URL`, its two methods wrapped and left configurable and writable as they were
  Object.defineProperties(PageURL, {
    createObjectURL: {
      configurable: true,
      enumerable: true,
      writable: true,
      value: function createObjectURL (source: Blob | MediaSource): string {
        const address = create.call(PageURL, source)
        if (source instanceof PageBlob) made.set(address, source)
        return address
      }
    },
    revokeObjectURL: {
      configurable: true,
      enumerable: true,
      writable: true,
      value: function revokeObjectURL (address: string): void {
        made.delete(String(address))
        revoke.call(PageURL, address)
      }
    }
  })

  // orivon:locked-global -- the page's own prototype, its accessor wrapped and left configurable as it was
  Object.defineProperty(Context.prototype, 'audioWorklet', {
    ...contextOf,
    get (this: BaseAudioContext): AudioWorklet {
      const worklet = readContext.call(this) as AudioWorklet
      contexts.set(worklet, this)
      return worklet
    }
  })

  /** The module of `text` evaluated in the worklet of `context`; rejects as `addModule` does where it is no module. */
  const evaluate = (context: BaseAudioContext, options: TextOptions): Promise<void> => new Promise((resolve, reject) => {
    const node = new Node(context, PROCESSOR, { numberOfInputs: 0, processorOptions: options })
    waiting.add(node)
    const end = (settle: () => void): void => {
      waiting.delete(node)
      node.port.close()
      settle()
    }
    node.port.onmessage = ({ data }: MessageEvent<TextAnswer>) => {
      end(() => {
        if (data.ran) resolve()
        else if (data.name === 'SyntaxError') reject(new realm.SyntaxError(data.message))
        // A policy of the page's own with no 'unsafe-eval', or an import.
        else reject(new realm.DOMException(`The worklet module made from text did not run: ${data.name}: ${data.message}`, 'AbortError'))
      })
    }
    node.onprocessorerror = () => { end(() => { reject(new realm.DOMException('The worklet module made from text did not run.', 'AbortError')) }) }
  })

  // orivon:locked-global -- the page's own prototype, its method wrapped and left configurable and writable as it was
  Object.defineProperty(PageWorklet.prototype, 'addModule', {
    configurable: true,
    enumerable: true,
    writable: true,
    value: async function addModule (this: Worklet, moduleURL: string | URL, ...rest: [WorkletOptions?]): Promise<void> {
      const address = String(moduleURL)
      const context = contexts.get(this)
      const before = ran.get(this)?.get(address)
      if (before !== undefined) { await before; return }
      const blob = made.get(address.replace(/#.*$/s, ''))
      if (blob === undefined || context === undefined || context.state === 'closed') { await add.call(this, moduleURL, ...rest); return }
      const running = (async () => {
        const text = await blob.text()
        await add.call(this, file, ...rest)
        await evaluate(context, { text, address })
      })()
      const given = ran.get(this) ?? new Map<string, Promise<void>>()
      ran.set(this, given.set(address, running))
      await running
    }
  })
}
