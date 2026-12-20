// `util.debuglog` and `util.debug`: Node 24.11.1's (lib/internal/util/debuglog.js). `NODE_DEBUG` is read once, when this module
// loads, as Node reads it at start: a comma list of sections, matched without regard to case, where `*` stands for any text.
// A logger writes `SECTION PID: message` to `process.stderr`, with the pid in colour when stderr would be coloured. The
// timers of `console.time` that Node builds on this file belong to the console module and are not part of it.
//
// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

import { format, formatWithOptions } from './util-format.js'
import { inspect } from './util-inspect.js'
import { RegExpPrototypeExec, ReflectApply, StringPrototypeToLowerCase, StringPrototypeToUpperCase } from './util-primordials.js'
import { shouldColorize } from './util-style.js'

type Logger = (...args: unknown[]) => void

// `debugImpls` and `testEnabled` are set when this module loads, from the `NODE_DEBUG` it finds then.
const debugImpls: Record<string, Logger> = { __proto__: null } as unknown as Record<string, Logger>
// The process is read into a local first: a bundler's define of `globalThis.process.env` (an Electron preload build has
// one) also matches that chain written with `?.` and drops the `?.`, which throws where no global `process` is installed.
const processAtLoad = globalThis.process as { env?: Record<string, string | undefined> } | undefined
const testEnabled = initializeDebugEnv(processAtLoad === undefined ? undefined : processAtLoad.env?.NODE_DEBUG)

/** The test of a section name against `debugEnv`, the value of `NODE_DEBUG` at load. */
function initializeDebugEnv (debugEnv: string | undefined): (section: string) => boolean {
  if (debugEnv) {
    // This is run before any user code, it's OK not to use primordials.
    const escaped = debugEnv.replace(/[|\\{}()[\]^$+?.]/g, '\\$&')
      .replaceAll('*', '.*')
      .replaceAll(',', '$|^')
    const debugEnvRegex = new RegExp(`^${escaped}$`, 'i')
    return (str) => RegExpPrototypeExec(debugEnvRegex, str) !== null
  }
  return () => false
}

// Emits warning when user sets
// NODE_DEBUG=http or NODE_DEBUG=http2.
function emitWarningIfNeeded (set: string): void {
  if (set === 'HTTP' || set === 'HTTP2') {
    globalThis.process.emitWarning('Setting the NODE_DEBUG environment variable ' +
      'to \'' + StringPrototypeToLowerCase(set) + '\' can expose sensitive ' +
      'data (such as passwords, tokens and authentication headers) ' +
      'in the resulting log.')
  }
}

const noop: Logger = () => {}

function debuglogImpl (enabled: boolean, set: string): Logger {
  if (debugImpls[set] === undefined) {
    if (enabled) {
      const pid = globalThis.process.pid
      emitWarningIfNeeded(set)
      debugImpls[set] = function debug (...args: unknown[]): void {
        const colors = shouldColorize(globalThis.process.stderr)
        const msg = formatWithOptions({ colors }, ...args)
        const coloredPID = inspect(pid, { colors })
        globalThis.process.stderr.write(format('%s %s: %s\n', set, coloredPID, msg))
      }
    } else {
      debugImpls[set] = noop
    }
  }
  return debugImpls[set]!
}

// debuglogImpl depends on process.pid and process.env.NODE_DEBUG,
// so it needs to be called lazily in top scopes of internal modules
// that may be loaded before these run time states are allowed to
// be accessed.
export function debuglog (set: string, cb?: (logger: Logger) => void): Logger & { readonly enabled: boolean } {
  function init (): void {
    set = StringPrototypeToUpperCase(set)
    enabled = testEnabled(set)
  }
  let debug: Logger = (...args) => {
    init()
    // Only invokes debuglogImpl() when the debug function is
    // called for the first time.
    debug = debuglogImpl(enabled, set)
    if (typeof cb === 'function') {
      Object.defineProperty(debug, 'enabled', {
        __proto__: null,
        get () {
          return enabled
        },
        configurable: true,
        enumerable: true
      } as PropertyDescriptor)
      cb(debug)
    }
    ReflectApply(debug, undefined, args)
  }
  let enabled: boolean
  let test = (): boolean => {
    init()
    test = () => enabled
    return enabled
  }
  const logger: Logger = (...args) => {
    // Improve performance when debug is disabled
    if (enabled === false) return
    ReflectApply(debug, undefined, args)
  }
  Object.defineProperty(logger, 'enabled', {
    __proto__: null,
    get () {
      return test()
    },
    configurable: true,
    enumerable: true
  } as PropertyDescriptor)
  return logger as Logger & { readonly enabled: boolean }
}
