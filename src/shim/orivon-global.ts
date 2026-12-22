// Reads the real `orivon` capability surface off the global object, the same
// pattern src/shim-electron/index.ts already uses (that file is a sibling
// stream's, not importable from here -- see README.md's import boundary --
// so this is a second, small copy rather than a shared one).
//
// Read once per caller, never cached at module-load time: http/http.ts and
// http/https.ts each call this inside their own factory setup, not at their
// own top level, so a test can stub `globalThis.orivon` per-case without
// import-order games.

import type { Orivon } from '../contracts/capability-api.js'

/**
 * The child host's own override (`worker/host.ts`'s `createChildHost`, alongside its sibling
 * `child-process/host-client.ts`'s `preferLocalWorkers`): the host's own `orivon` is kept off
 * `globalThis` on purpose (`preload/child-host.ts`'s own header -- the host runs no page code, so
 * there is nothing to expose it to), but `child-process/spawn.ts`'s `launchChild` still calls
 * `getOrivon()` to serve a local child's own Worker, whichever scope it runs in. Without this, a
 * spawnSync served on the host (a WASI program's own nested spawn, say) fails every time with
 * "window.orivon is not present": the grandchild's own Worker never starts, and spawnSync's own
 * caller sees a spawn failure with no orivon anywhere to blame it on. In a page `getOrivon()` is
 * `globalThis.orivon`, as installed, but in the frame of a `<webview>` whose page is given none
 * (`bundler/frame-globals.ts`).
 */
let override: Orivon | undefined

/** Called once by the child host at its construction (`worker/host.ts`), by a spawned program's Worker with its own client, and by a frame whose page has no `orivon`. */
export function setOrivon (orivon: Orivon): void {
  override = orivon
}

/** Whether `getOrivon()` has an `orivon` to return, which it has not where the shim's globals run outside a Web3site's tab. */
export function hasOrivon (): boolean {
  return (override ?? (globalThis as { orivon?: Orivon }).orivon) !== undefined
}

/** The same, `undefined` where there is none: for a question whose answer is then no. */
export function orivonIfAny (): Orivon | undefined {
  return override ?? (globalThis as { orivon?: Orivon }).orivon
}

export function getOrivon (): Orivon {
  const found = orivonIfAny()
  if (found === undefined) {
    throw new Error(
      'orivon-node-shim: window.orivon is not present -- this module only works inside a ' +
      'Web3site\'s tab, after the preload has run.'
    )
  }
  return found
}
