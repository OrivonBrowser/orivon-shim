// The shim builtins a run-time `require('name')` can return: every module-map.ts
// row but the ones below, which stand on heavier machinery than a CommonJS
// loader should pull into every bundle that has one (child_process, wasi,
// worker_threads, module, electron). An app that needs one of those at run
// time registers it with registerBuiltin. Statically imported, so a bundle
// holds them whether or not a require ever asks.

import assert from './assert.js'
import asyncHooks from './async-hooks.js'
import buffer from './buffer.js'
import consoleModule from './console.js'
import constants from './constants.js'
import crypto from './crypto.js'
import diagnosticsChannel from './diagnostics-channel.js'
import events from 'events'
import fs from '../fs/fs.js'
import fsPromises from '../fs/promises.js'
import http from '../http/http.js'
import http2 from './http2.js'
import https from '../http/https.js'
import dgram from '../net/dgram.js'
import dns from '../net/dns.js'
import dnsPromises from '../net/dns-promises.js'
import net from '../net/net.js'
import tls from '../net/tls.js'
import os from './os.js'
import path from './path.js'
import processModule from './process.js'
import { installProcessLookups } from './process-lookups.js'
import perfHooks from './perf-hooks.js'
import querystring from './querystring.js'
import readline from './readline.js'
import readlinePromises from './readline-promises.js'
import stream from 'stream'
import streamPromises from './stream-promises.js'
import stringDecoder from './string-decoder.js'
import timers from './timers.js'
import timersPromises from './timers-promises.js'
import tty from './tty.js'
import url from './url.js'
import util from './util.js'
import utilTypes from './util-types.js'
import vm from './vm.js'
import zlib from './zlib.js'
import assertStrict from './assert-strict.js'
import pathWin32 from './path-win32.js'
import streamConsumers from './stream-consumers.js'
import sea from './sea.js'
import sys from './sys.js'
import punycode from './punycode.js'
import streamWeb from './stream-web-classes.js'
import httpAgent from './legacy/http-agent.js'
import httpClient from './legacy/http-client.js'
import httpIncoming from './legacy/http-incoming.js'
import httpOutgoing from './legacy/http-outgoing.js'
import httpServer from './legacy/http-server.js'
import httpCommon from './legacy/http-common.js'
import streamDuplex from './legacy/stream-duplex.js'
import streamReadable from './legacy/stream-readable.js'
import streamWritable from './legacy/stream-writable.js'
import streamPassthrough from './legacy/stream-passthrough.js'
import streamTransform from './legacy/stream-transform.js'
import streamWrap from './legacy/stream-wrap.js'
import tlsCommon from './legacy/tls-common.js'
import tlsWrap from './legacy/tls-wrap.js'

const registry = new Map<string, unknown>(Object.entries({
  'assert/strict': assertStrict,
  'path/win32': pathWin32,
  'stream/consumers': streamConsumers,
  sea,
  sys,
  punycode,
  'stream/web': streamWeb,
  _http_agent: httpAgent,
  _http_client: httpClient,
  _http_incoming: httpIncoming,
  _http_outgoing: httpOutgoing,
  _http_server: httpServer,
  _http_common: httpCommon,
  _stream_duplex: streamDuplex,
  _stream_readable: streamReadable,
  _stream_writable: streamWritable,
  _stream_passthrough: streamPassthrough,
  _stream_transform: streamTransform,
  _stream_wrap: streamWrap,
  _tls_common: tlsCommon,
  _tls_wrap: tlsWrap,
  assert,
  async_hooks: asyncHooks,
  buffer,
  console: consoleModule,
  constants,
  crypto,
  diagnostics_channel: diagnosticsChannel,
  dgram,
  dns,
  'dns/promises': dnsPromises,
  events,
  fs,
  'fs/promises': fsPromises,
  http,
  http2,
  https,
  net,
  os,
  path,
  'path/posix': path,
  process: processModule,
  perf_hooks: perfHooks,
  querystring,
  readline,
  'readline/promises': readlinePromises,
  stream,
  'stream/promises': streamPromises,
  string_decoder: stringDecoder,
  timers,
  'timers/promises': timersPromises,
  tls,
  tty,
  url,
  util,
  'util/types': utilTypes,
  vm,
  zlib
}))
const lazy = new Map<string, () => unknown>()

// process.getBuiltinModule reads its data from this registry (process.binding and process.loadEnvFile read what the modules register as they load).
installProcessLookups({ get: (name) => loadBuiltin(name) })

/** Makes `require(name)` (bare or `node:`-prefixed) return `exports`. */
export function registerBuiltin (name: string, exports: unknown): void {
  registry.set(name.replace(/^node:/, ''), exports)
}

/** Makes `require(name)` run `load`, the first time it is asked, and return what it answers. A module that registers itself as it is evaluated is then the one kept. */
export function registerLazyBuiltin (name: string, load: () => unknown): void {
  const bare = name.replace(/^node:/, '')
  if (!registry.has(bare)) lazy.set(bare, load)
}

export function hasBuiltin (name: string): boolean {
  const bare = name.replace(/^node:/, '')
  return registry.has(bare) || lazy.has(bare)
}

export function loadBuiltin (name: string): unknown {
  const bare = name.replace(/^node:/, '')
  const load = lazy.get(bare)
  if (load !== undefined) {
    lazy.delete(bare)
    if (!registry.has(bare)) {
      const exports = load()
      if (!registry.has(bare)) registry.set(bare, exports)
    }
  }
  return registry.get(bare)
}
