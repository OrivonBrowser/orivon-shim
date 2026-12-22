// `webFrameMain.collectJavaScriptCallStack`. Chromium reads the stack of the script running in a frame, only for a
// document that opted in with `Document-Policy: include-js-call-stacks-in-crash-reports`; any other document answers a
// fixed sentence (Blink's `javascript_call_stack_collector.cc`). A page cannot stop a script to read it, so a document
// that opted in gets what Electron gives a frame running no script: a promise that does not settle.

import type { RealmGlobal } from './seams.js'

export const NOT_OPTED_IN = 'Website owner has not opted in for JS call stacks in crash reports.'

/** Whether a `Document-Policy` header opts the document in. */
export function optsIn (policy: string | null | undefined): boolean {
  return (policy ?? '').split(',').some((member) => /^\s*include-js-call-stacks-in-crash-reports\s*(=\s*\?1\s*)?(;.*)?$/.test(member))
}

/** A page cannot read its own response's headers, so the document is asked for again. */
async function policyOf (page: RealmGlobal): Promise<string | null> {
  const fetch = (page as { fetch?: typeof globalThis.fetch }).fetch
  const address = page.location?.href
  if (fetch === undefined || address === undefined || !/^https?:/i.test(address)) return null
  try {
    return (await fetch.call(page, address, { method: 'HEAD' })).headers.get('document-policy')
  } catch {
    return null
  }
}

export async function collectCallStack (page: RealmGlobal | undefined, gone: () => boolean): Promise<string> {
  const disposed = (): Error => new Error('Render frame was disposed before WebFrameMain could be accessed')
  if (page === undefined || gone()) throw disposed()
  const policy = await policyOf(page)
  if (gone()) throw new Error('Render frame was disposed before call stack was received')
  return optsIn(policy) ? await new Promise<string>(() => {}) : NOT_OPTED_IN
}
