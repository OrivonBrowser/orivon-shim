// The Node layer of a page that has an origin of its own and is given Node (`src/shim-electron/isolated-ipc.ts`): the
// globals a page of a window has, and the modules of Node that need no origin. Registered before the page's agent starts
// (`shared-runtime.ts`), and evaluated only when such a page asks: `installGlobals` and each module run in the frame.
//
// A module that needs files, storage or a network is not here, so the page's `require` refuses it by name.

import bufferPackage from 'buffer/'
import { installNodeBuffer } from '../polyfills/buffer-node.js'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type ShimProcess } from '../globals.js'
import { applyIdentity } from '../../shim-electron/identity.js'
import { provideIsolatedNode, type IsolatedNodeLayer } from '../../shim-electron/isolated-ipc.js'

/** Each `require()` is resolved by the plugin, and runs when the page first asks. */
const MODULES: Readonly<Record<string, () => unknown>> = {
  assert: () => require('assert'),
  'assert/strict': () => require('assert/strict'),
  buffer: () => require('buffer'),
  events: () => require('events'),
  os: () => require('os'),
  path: () => require('path'),
  'path/posix': () => require('path/posix'),
  'path/win32': () => require('path/win32'),
  process: () => require('process'),
  punycode: () => require('punycode'),
  querystring: () => require('querystring'),
  stream: () => require('stream'),
  'stream/consumers': () => require('stream/consumers'),
  'stream/promises': () => require('stream/promises'),
  'stream/web': () => require('stream/web'),
  string_decoder: () => require('string_decoder'),
  sys: () => require('sys'),
  timers: () => require('timers'),
  'timers/promises': () => require('timers/promises'),
  url: () => require('url'),
  util: () => require('util'),
  'util/types': () => require('util/types')
}

export const isolatedNodeLayer: IsolatedNodeLayer = (view, { env, identity }) => {
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, view as unknown as GlobalsTarget)
  const FrameBuffer = installNodeBuffer(bufferPackage.Buffer as unknown as Parameters<typeof installNodeBuffer>[0])
  Object.defineProperty(view, 'Buffer', { value: FrameBuffer, writable: true, configurable: true, enumerable: false })
  const process = view.process as unknown as { env: ShimProcess['env'] }
  process.env = { ...env }
  if (identity !== undefined) applyIdentity(view, { ...identity, identify: true })
  return (name) => Object.hasOwn(MODULES, name) ? MODULES[name]?.() : undefined
}

provideIsolatedNode(isolatedNodeLayer)
