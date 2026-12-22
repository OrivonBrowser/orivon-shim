// What a realm holds in place of a Web Worker another realm made for it: the `Worker` members a child is run through, over
// a port to that realm, which posts what it is sent to the Web Worker and sends back what that says. A structured clone
// and a transfer cross the port as they would cross the Worker's own `postMessage`.

export type ToLinked =
  | { readonly type: 'post', readonly message: unknown, readonly transfer: Transferable[] }
  | { readonly type: 'terminate' }

export type FromLinked =
  | { readonly type: 'message', readonly data: unknown }
  | { readonly type: 'error', readonly message: string }

export class LinkedWorker {
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  protected readonly link: MessagePort

  constructor (link: MessagePort) {
    this.link = link
    link.onmessage = (event: MessageEvent<FromLinked>) => {
      if (event.data.type === 'message') this.onmessage?.(new MessageEvent('message', { data: event.data.data }))
      else this.fail(event.data.message)
    }
    ;(link as { unref?: () => void }).unref?.()
  }

  /** Reports an error of the Web Worker, or that none could be made. */
  fail (message: string): void {
    this.onerror?.({ message, preventDefault: () => {} } as ErrorEvent)
  }

  postMessage (message: unknown, transfer: Transferable[] = []): void {
    this.link.postMessage({ type: 'post', message, transfer } satisfies ToLinked, transfer)
  }

  terminate (): void {
    this.link.postMessage({ type: 'terminate' } satisfies ToLinked)
  }
}
