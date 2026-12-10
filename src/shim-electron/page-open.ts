// The page host of a page nothing holds: a page that imports `electron` and has no boot. Its scripts run as the
// browser runs them, so `held` is `false` from the start, `release()` does nothing, and the three promises follow the
// document's own events.

import type { CreatePageHost, PageHost } from './seams.js'

export const createPageHost: CreatePageHost = (env) => {
  const { document } = env.global
  const view = env.global as unknown as Partial<Pick<Window, 'addEventListener' | 'requestAnimationFrame'>>
  const here = Promise.resolve()
  const heard = async (target: Pick<EventTarget, 'addEventListener'>, type: string): Promise<void> => {
    await new Promise<void>((resolve) => { target.addEventListener(type, () => { resolve() }, { once: true }) })
  }
  const listens = typeof document?.addEventListener === 'function'
  const dom = document === undefined || !listens || document.readyState !== 'loading' ? here : heard(document, 'DOMContentLoaded')
  const painted = dom.then(async () => {
    const frame = view.requestAnimationFrame
    if (typeof frame !== 'function') return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 100)
      frame.call(view, () => { frame.call(view, () => { clearTimeout(timer); resolve() }) })
    })
  })
  const loaded = document === undefined || !listens || document.readyState === 'complete' || typeof view.addEventListener !== 'function'
    ? here
    : heard(view as Pick<EventTarget, 'addEventListener'>, 'load')
  const host: PageHost = {
    held: false,
    release: () => {},
    whenDomReady: () => dom,
    whenPainted: () => painted,
    whenLoaded: () => loaded,
    paint: () => {},
    showError: (error) => { console.error(error) }
  }
  return host
}
