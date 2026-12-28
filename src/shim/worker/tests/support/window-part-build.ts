// How the two scripts of the kernel's Worker are built apart. The kernel's own takes a stand-in for each module of the
// window part, which calls the part where the Worker was given it; the part takes what it shares with the kernel from
// wasix/kernel/window/given.ts instead of bundling a second copy.

import { fileURLToPath } from 'node:url'
import { relative, resolve } from 'node:path'
import type { Plugin } from 'esbuild'
import { given } from '../../../wasix/kernel/window/given.js'

const SHIM = fileURLToPath(new URL('../../../', import.meta.url))

const PART = 'globalThis.__orivonWindows'

/** What the kernel calls of the part, and what each call answers where there is none. */
export const STAND_INS: Readonly<Record<string, string>> = {
  'wasix/kernel/vfs/page-marks': `export const markPageSockets = (vfs, sockets) => ${PART}?.markPageSockets(vfs, sockets)`,
  'wasix/kernel/input/page-device': `export const servePageDevices = (vfs, devices) => ${PART}?.servePageDevices(vfs, devices)`,
  'wasix/kernel/sockets/page-server': `export const pageServerAt = (call, path) => ${PART}?.pageServerAt(call, path)
export const pageSocketTaken = (call, path) => ${PART}?.pageSocketTaken(call, path)
export const caughtUp = (call, behind) => ${PART}.caughtUp(call, behind)`,
  // Without the part a memfd stays where the C library put it, which it knows how to do without the host.
  'wasix/kernel/shared/own-memory': `import { E } from './wasix/kernel/errno.ts'
export const mapOwn = (process, node, address, length, offset) => ${PART} === undefined ? -E.NOSYS : ${PART}.mapOwn(process, node, address, length, offset)
export const behindOwn = (process, address, length) => ${PART}?.behindOwn(process, address, length) ?? []
export const unmapOwn = (process, address, length) => ${PART}?.unmapOwn(process, address, length) ?? []`,
  'worker/later-files': `export function LaterFiles (options) { return new ${PART}.LaterFiles(options) }`
}

/** `module` as the path below src/shim, with `/` on every system and no extension. */
const moduleOf = (resolveDir: string, path: string): string => relative(SHIM, resolve(resolveDir, path)).replaceAll('\\', '/').replace(/\.(js|ts)$/, '')

function replacing (name: string, contents: Readonly<Record<string, string>>): Plugin {
  return {
    name,
    setup (build) {
      build.onResolve({ filter: /^\.\.?\// }, ({ path, resolveDir, namespace }) => {
        const module = moduleOf(resolveDir, path)
        return namespace === 'file' && Object.hasOwn(contents, module) ? { path: module, namespace: name } : undefined
      })
      build.onLoad({ filter: /.*/, namespace: name }, ({ path }) => ({ contents: contents[path] as string, loader: 'js', resolveDir: SHIM }))
    }
  }
}

export const withoutWindowPart = (): Plugin => replacing('window-stand-ins', STAND_INS)

export const windowPartAlone = (): Plugin =>
  replacing('window-given', Object.fromEntries(Object.keys(given).map((module) => [module, `module.exports = __orivonGiven[${JSON.stringify(module)}]`])))

export const WINDOW_PART_BANNER = 'globalThis.__orivonWindowPart = (__orivonGiven) => {'
export const WINDOW_PART_FOOTER = 'return orivonWindows }'
