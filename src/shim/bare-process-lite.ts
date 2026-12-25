// The `process` of a Worker the app starts itself whose modules ask little of it: `path` its working folder, `util` and
// `events` a tick and a warning. Such a bundle does not carry the whole of ./globals.ts. A module that needs more
// imports ./bare-globals.ts, which puts the whole process in this one's place (bundler/bare-globals-step.ts).

import { nodeVersion } from './node-builtin-exports.generated.json'
import { VIRTUAL_ROOT, VIRTUAL_TMPDIR } from './virtual-root.js'

const realm = globalThis as unknown as Record<string | symbol, unknown>

/** Marks the process made here. */
export const LITE = Symbol.for('orivon.process.lite')
/** Marks a realm that was given no globals, once one of them is installed here (./bare-buffer.ts). */
export const BARE = Symbol.for('orivon.bare-realm')

const stream = (print: (text: string) => void): object => ({
  isTTY: false,
  write: (text: unknown): boolean => { print(String(text).replace(/\n$/, '')); return true }
})

if (realm['window'] === undefined && realm['process'] === undefined) {
  const process = {
    [LITE]: true,
    // The variables the whole process starts with (globals.ts, which is serialised and may name no module's value).
    env: {
      HOME: VIRTUAL_ROOT, USERPROFILE: VIRTUAL_ROOT, APPDATA: VIRTUAL_ROOT, TMPDIR: VIRTUAL_TMPDIR, TMP: VIRTUAL_TMPDIR, TEMP: VIRTUAL_TMPDIR,
      PATH: '/usr/local/bin:/usr/bin:/bin', USER: 'user', LOGNAME: 'user', SHELL: '/bin/sh', LANG: 'C.UTF-8', PWD: VIRTUAL_ROOT
    },
    argv: [],
    execArgv: [],
    platform: 'linux',
    arch: 'x64',
    pid: 1,
    version: nodeVersion,
    versions: { node: nodeVersion.slice(1) },
    cwd: () => VIRTUAL_ROOT,
    nextTick: (callback: (...args: unknown[]) => void, ...args: unknown[]) => { queueMicrotask(() => { callback(...args) }) },
    emitWarning: (warning: unknown, type?: unknown) => {
      const kind = typeof type === 'string' ? type : 'Warning'
      console.warn(warning instanceof Error ? `${warning.name}: ${warning.message}` : `${kind}: ${String(warning)}`)
    },
    on: () => process,
    once: () => process,
    off: () => process,
    removeListener: () => process,
    listenerCount: () => 0,
    emit: () => false,
    stdout: stream((text) => { console.log(text) }),
    stderr: stream((text) => { console.error(text) })
  }
  realm[BARE] = true
  // Each name is written out: a Worker's own globals, never a page's (the check above), that a program may replace.
  Object.defineProperty(realm, 'process', { value: process, writable: true, configurable: true, enumerable: false })
  Object.defineProperty(realm, 'global', { value: realm, writable: true, configurable: true, enumerable: false })
  if (realm['setImmediate'] === undefined) {
    Object.defineProperty(realm, 'setImmediate', { value: (callback: (...args: unknown[]) => void, ...args: unknown[]) => setTimeout(() => { callback(...args) }, 0), writable: true, configurable: true, enumerable: false })
    Object.defineProperty(realm, 'clearImmediate', { value: (timer: ReturnType<typeof setTimeout>) => { clearTimeout(timer) }, writable: true, configurable: true, enumerable: false })
  }
}
