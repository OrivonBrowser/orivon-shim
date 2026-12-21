// What an app's `process` and `os` say the program is running on: Node, on a
// Linux x64 machine, as the files it sees are (virtual-root.ts: POSIX paths,
// case-sensitive, no drive letters) whatever the host. Passed to
// installGlobals as an option, because that function is serialised into the
// page and may not name a module-level value. The Node version is the one the
// shim's surface is measured against (node-builtin-exports.generated.json),
// so the version an app reads and the members it finds agree. What `process`
// says about Node's own build (release, versions, config, features, the
// modules a program starts with, the flags Node allows in NODE_OPTIONS) is the
// recording process-identity.generated.json holds: it names Node's components,
// not the engine that runs the page.

import { nodeVersion } from './node-builtin-exports.generated.json'
import {
  allowedNodeEnvironmentFlags, argv0, config, debugPort, features, moduleLoadList, release, versions
} from './process-identity.generated.json'

export interface NodeIdentity {
  /** `process.versions.node`: no `v`. */
  readonly node: string
  readonly platform: 'linux'
  /** `os.type()`'s name for the platform. */
  readonly osType: 'Linux'
  readonly arch: 'x64'
  /** `process.release`: name, lts, sourceUrl and headersUrl, in Node's order. */
  readonly release: Readonly<Record<string, string>>
  /** `process.versions`: Node's 27 entries in its order, never `electron` or `chrome`. */
  readonly versions: Readonly<Record<string, string>>
  /** `process.config`, which installGlobals copies and freezes at every depth. */
  readonly config: { readonly target_defaults: unknown, readonly variables: unknown }
  /** `process.features`, with `inspector` false: the shim has none. */
  readonly features: Readonly<Record<string, boolean | string>>
  /** `process.moduleLoadList`: what a fresh CommonJS program has loaded. */
  readonly moduleLoadList: readonly string[]
  /** The array behind `process.allowedNodeEnvironmentFlags`, in Node's order (three flags are in it twice). */
  readonly allowedNodeEnvironmentFlags: readonly string[]
  /** `process.argv0`. */
  readonly argv0: string
  /** `process.debugPort` at start. */
  readonly debugPort: number
}

// Named imports, so a bundler keeps these values and not the generated files' whole export tables.
export const NODE_IDENTITY: NodeIdentity = {
  node: nodeVersion,
  platform: 'linux',
  osType: 'Linux',
  arch: 'x64',
  release,
  versions,
  config,
  features: { ...features, inspector: false },
  moduleLoadList,
  allowedNodeEnvironmentFlags,
  argv0,
  debugPort
}
