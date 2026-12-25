// Node's `Buffer` for a Worker the app starts itself, which was given none. A page and its frames have a `window`, and
// theirs is the boot's to give. The plugin imports this into each module that reads the global `Buffer`
// (bundler/bare-globals-step.ts).

import bufferPackage from 'buffer/'
import { installNodeBuffer } from './polyfills/buffer-node.js'

const realm = globalThis as unknown as { window?: unknown, process?: unknown, Buffer?: unknown, [key: symbol]: unknown }

// A realm that was given a `process` by someone else was given what it has: only one with none, or with one installed
// here, gets a `Buffer`.
if (realm.window === undefined && realm.Buffer === undefined && (realm.process === undefined || realm[Symbol.for('orivon.bare-realm')] === true)) {
  const value = installNodeBuffer(bufferPackage.Buffer as unknown as Parameters<typeof installNodeBuffer>[0])
  Object.defineProperty(realm, 'Buffer', { value, writable: true, configurable: true, enumerable: false })
}
