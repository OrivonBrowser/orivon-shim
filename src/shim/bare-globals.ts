// Node's globals for a Worker the app starts itself, which was given none. A page and its frames have a `window`, and
// theirs are the boot's to give; the shim's own Workers install their own. In all of those this does nothing.
// The plugin imports it into each module of the shim and of its dependencies that reads one of these globals
// (bundler/bare-globals-step.ts), so it has run before that module does.

import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from './globals.js'
import bufferPackage from 'buffer/'
import { installNodeBuffer } from './polyfills/buffer-node.js'

const realm = globalThis as unknown as { window?: unknown, process?: unknown, Buffer?: unknown }

if (realm.window === undefined && realm.process === undefined) {
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, realm as unknown as GlobalsTarget)
  if (realm.Buffer === undefined) {
    const value = installNodeBuffer(bufferPackage.Buffer as unknown as Parameters<typeof installNodeBuffer>[0])
    Object.defineProperty(realm, 'Buffer', { value, writable: true, configurable: true, enumerable: false })
  }
}
