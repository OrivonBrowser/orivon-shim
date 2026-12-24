// Node's globals for a Worker the app starts itself, which was given none. A page and its frames have a `window`, and
// theirs are the boot's to give; the shim's own Workers install their own. In all of those this does nothing.
// The plugin imports it into each module of the shim and of its dependencies that reads one of these globals and needs
// the whole of them (bundler/bare-globals-step.ts), so it has run before that module does.

import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from './globals.js'
import { BARE, LITE } from './bare-process-lite.js'

const realm = globalThis as unknown as Record<string, unknown> & { window?: unknown, process?: Record<symbol, unknown> }

if (realm.window === undefined && (realm.process === undefined || realm.process[LITE] === true)) {
  // What ./bare-process-lite.ts gave goes first: the whole process takes its place.
  const lite = realm.process as { env: Record<string, string>, argv: string[] } | undefined
  if (lite !== undefined) for (const name of ['process', 'global', 'setImmediate', 'clearImmediate']) Reflect.deleteProperty(realm, name)
  realm[BARE as unknown as string] = true
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, realm as unknown as GlobalsTarget)
  // A module that ran before may hold these two, or have set a variable: the whole process keeps them.
  if (lite !== undefined) Object.assign(realm.process as object, { env: Object.assign(lite.env, { ...(realm.process as unknown as typeof lite).env, ...lite.env }), argv: lite.argv })
}
