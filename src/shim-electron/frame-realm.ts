// What the frame of a later window takes from the tab's realm.
//
// The page of a later window runs in a frame of the tab (`hidden-frame.ts`), and its scripts were built as the tab's
// were: for Node. A frame is a realm of its own, and the browser gives Node's globals to a tab's top frame alone, so
// the boot of a frame calls `joinTabRealm` before it does anything else there, and no script of the page has run by
// then.
//
// Node's globals. Of the names a Node program finds on its global object, a browser's window has every one but
// five. Four of them are the tab's own values here, held as the tab holds them: `process`, `Buffer`, `setImmediate`
// and `clearImmediate`. So the hidden page and the tab share one `process`, a `Buffer` in either is the other's, and
// a callback given to `setImmediate` in the frame runs in a task of the tab, where an error it throws is reported.
// The fifth, `global`, is the frame's own window. Every other name is the frame's own, as the browser made it:
// `fetch`, `crypto`, `TextEncoder`, the timers. `require` is no global of Node: the boot installs the runtime's for
// a page whose scripts call it (`require.ts`).

import type { RealmGlobal } from './seams.js'

/** The globals of Node a browser gives a window no value for, bar `global`: a frame takes each from its tab. */
export const NODE_GLOBALS = ['process', 'Buffer', 'setImmediate', 'clearImmediate'] as const

/**
 * Gives `frame` each of Node's globals `tab` holds and `frame` does not, under the descriptor the tab has it by but
 * always writable and configurable: an app may replace any of them. Where the tab has `global`, the frame's is the
 * frame itself.
 */
function giveNodeGlobals (frame: RealmGlobal, tab: RealmGlobal): void {
  for (const name of NODE_GLOBALS) {
    const value = tab[name]
    if (value === undefined || frame[name] !== undefined) continue
    const enumerable = Object.getOwnPropertyDescriptor(tab, name)?.enumerable ?? true
    Object.defineProperty(frame, name, { value, writable: true, configurable: true, enumerable })
  }
  if (tab.global !== undefined && frame.global === undefined) frame.global = frame
}

/**
 * Makes `frame`, the realm of a hidden window's page, one a script built for Node runs in, from `tab`, the realm of
 * the tab the frame is in. Called once per frame, before any script of its page.
 */
export function joinTabRealm (frame: RealmGlobal, tab: RealmGlobal): void {
  giveNodeGlobals(frame, tab)
}
