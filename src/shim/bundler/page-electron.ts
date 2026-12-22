// The `electron` module of a bundle the plugin made with the shim's modules in it (`modules: 'bundled'`): the page's
// runtime, given what the boot's runtime script gives a built app's (`shared-runtime.ts`), so a member of `electron`
// answers the same whoever built the bundle. That is the Node built-ins its members are made of (the files of `fs`, the
// requests of `http` and `https`, ...), the launch `utilityProcess.fork` starts its Worker through, and `safeStorage`'s
// key, opened before `ready`. In a page whose build placed a boot, the boot has done all of it and nothing is added here.
//
// Unlike the plugin beside it, this file runs in the page.

import buffer from '../polyfills/buffer.js'
import crypto from '../polyfills/crypto.js'
import stream from '../polyfills/stream.js'
import zlib from '../polyfills/zlib.js'
import fs from '../fs/fs.js'
import http from '../http/http.js'
import https from '../http/https.js'
import dns from '../net/dns.js'
import { launchUtilityProcess } from '../child-process/utility.js'
import { beforePageReady, pageRuntimeOf } from '../../shim-electron/runtime.js'
import { openKeyOf } from '../../shim-electron/safe-storage.js'
import { registerUtilityLaunch } from '../../shim-electron/utility-process.js'
import '../../shim-electron/index.js'

export * from '../../shim-electron/index.js'
export { default } from '../../shim-electron/index.js'

const runtime = pageRuntimeOf()
if (runtime !== undefined) {
  for (const [name, module] of Object.entries({ buffer, crypto, dns, fs, http, https, stream, zlib })) runtime.define(name, module)
  registerUtilityLaunch(launchUtilityProcess)
  beforePageReady(async (started) => { await openKeyOf(started.require('electron')) })
}
