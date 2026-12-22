// A page's `Worker` whose script is at an address of a scheme the app serves: the browser starts no worker there. The
// worker it starts instead holds what the page posts, is given the script the handler answers, runs it, and then
// hears what it held, as a worker does whose script was slow to come.
//
// The script is evaluated, so an import of its own, `importScripts` of an address of the scheme and `self.location` are
// not the app's; a script whose bytes are a file of the site is loaded from there and imports as any does.

/** Where a script is: a file of the site, or the text the handler made. */
export type WorkerScript = { readonly path: string } | { readonly text: string }

export interface SchemeWorkerDeps {
  /** The address the page named, resolved as the page resolves it. */
  readonly resolve: (address: unknown) => URL | undefined
  /** Whether the script at `url` is the handler's to give, and not a file the browser starts a worker of by itself. */
  readonly takes: (url: URL) => boolean
  /** The script at `url`; `undefined` where the handler has none. */
  readonly find: (url: URL) => Promise<WorkerScript | undefined>
  /** The page's realm. */
  readonly realm: { readonly Blob: typeof Blob, readonly URL: Pick<typeof URL, 'createObjectURL'>, readonly Event: typeof Event }
}

/** What the worker is started with; `key` is what the message that carries its script is known by. */
export const bootSource = (key: string): string => `(() => {
  const held = []
  const hold = async (event) => {
    event.stopImmediatePropagation()
    if (event.data?.key !== ${JSON.stringify(key)}) { held.push(event); return }
    const { path, text, module } = event.data
    try {
      if (text !== undefined) (0, eval)(text)
      else if (module) await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ path)
      else importScripts(path)
    } catch (error) { reportError(error) }
    removeEventListener('message', hold, { capture: true })
    for (const { data, ports, origin } of held.splice(0)) dispatchEvent(new MessageEvent('message', { data, ports: [...ports], origin }))
  }
  addEventListener('message', hold, { capture: true })
})()`

/** `Native`, the page's own class, with the scheme's scripts served. */
export function schemeWorker (Native: typeof Worker, deps: SchemeWorkerDeps): typeof Worker {
  const { realm } = deps
  const key = crypto.randomUUID()
  let boot: string | undefined
  return class Worker extends Native {
    constructor (address: string | URL, options?: WorkerOptions) {
      const url = deps.resolve(address)
      if (url === undefined || !deps.takes(url)) {
        super(address, options)
        return
      }
      boot ??= realm.URL.createObjectURL(new realm.Blob([bootSource(key)], { type: 'text/javascript' }))
      super(boot, options)
      void deps.find(url).catch(() => undefined).then((script) => {
        if (script === undefined) {
          this.terminate()
          this.dispatchEvent(new realm.Event('error', { cancelable: true }))
          return
        }
        this.postMessage({ key, module: options?.type === 'module', ...('text' in script ? { text: `${script.text}\n//# sourceURL=${url.href}` } : script) })
      })
    }
  }
}
