// What the frame of a hidden window is given as its runtime script begins: the first module of that script, so it
// runs before any module that reads a global as it loads.
//
// A browser gives an app tab Node's globals and `window.orivon` before its first script, and gives a frame of the tab
// neither. The page of a window after the first runs in such a frame (`src/shim-electron/hidden-frame.ts`), and its
// boot loads the runtime script there. In that realm this module gives the frame Node's globals of its own, as each
// renderer of Electron has its own: `process`, `global` and the timer functions (`setTimeout`, `setInterval`, `setImmediate`
// and their clear functions) as `../globals.ts` installs them in a tab, and `Buffer`, the `buffer` package's class evaluated in the frame, under Node's descriptor.
// The frame's `process.env` starts as a copy of the tab's, as a renderer inherits the environment main has when its
// window opens; a later change on either side is that side's own. `window.orivon` is the tab's, reached through the
// crossing of the two realms (`src/shim-electron/realm-crossing.ts`), so what it answers is the frame's own: its bytes
// and its errors are the frame's, as what one window of Electron receives is its own.
//
// The page of a `<webview>` that asked for no Node has none of them (`RuntimeGlobal.bare`): they are taken off the frame
// once its preload has run. The shim's own modules there go on with the `orivon` they had, and a bundle of the app's
// binds `process` and `Buffer` for itself.
//
// In the tab, in a Worker, and in a frame that already has a `process`, it does nothing.

import bufferPackage from 'buffer/'
import { setOrivon } from '../orivon-global.js'
import { installNodeBuffer } from '../polyfills/buffer-node.js'
import { tabOf } from '../../shim-electron/hidden-frame.js'
import { crossingOf } from '../../shim-electron/realm-crossing.js'
import { RUNTIME_GLOBAL, type RealmGlobal } from '../../shim-electron/seams.js'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type ShimProcess } from '../globals.js'

/** Gives `frame`, the realm of a hidden window's page whose boot has loaded the runtime script, Node's globals of its own and the tab's `orivon`, crossed. */
export function giveFrameGlobals (frame: RealmGlobal): void {
  if (frame[RUNTIME_GLOBAL]?.env === undefined || frame.process !== undefined) return
  const tab = tabOf(frame)?.tab
  if (tab === undefined) return
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, frame as unknown as GlobalsTarget)
  const FrameBuffer = installNodeBuffer(bufferPackage.Buffer as unknown as Parameters<typeof installNodeBuffer>[0])
  const target = frame
  Object.defineProperty(target, 'Buffer', { value: FrameBuffer, writable: true, configurable: true, enumerable: false })
  // A literal of this module, which the frame evaluates: the frame's own object, holding the tab's strings.
  const own = frame.process as unknown as { env: ShimProcess['env'] }
  own.env = { ...tab.process?.env }
  if (frame.orivon === undefined && tab.orivon !== undefined) frame.orivon = crossingOf(frame, tab).here(tab.orivon) as NonNullable<RealmGlobal['orivon']>
  frame[RUNTIME_GLOBAL].bare = () => {
    if (frame.orivon !== undefined) setOrivon(frame.orivon)
    for (const name of ['orivon', 'process', 'Buffer', 'global', 'setImmediate', 'clearImmediate', 'require', 'module']) Reflect.deleteProperty(frame, name)
  }
}

giveFrameGlobals(globalThis as unknown as RealmGlobal)
