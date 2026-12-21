// `util.styleText`: Node 24.11.1's (lib/util.js), with the colour decision it makes through `shouldColorize`
// (internal/util/colors.js) and the colour depth of `tty.getColorDepth` (internal/tty.js). The shim's `process.stdout` is
// not a terminal (`isTTY` is false), so a call that validates its stream returns the text without escape codes, as Node
// does when its output is piped, and `validateStream: false` always returns them. In this build `process.platform` is
// `linux`, so the Windows build-number branch of `getColorDepth` is never taken and is not ported.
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

import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { validateBoolean, validateString } from './util-argument-checks.js'
import { inspect } from './util-inspect.js'
import {
  ArrayIsArray,
  ArrayPrototypeIncludes,
  ArrayPrototypeJoin,
  ArrayPrototypeMap,
  ArrayPrototypePush,
  ArrayPrototypeReduce,
  ArrayPrototypeSome,
  ObjectKeys,
  ObjectPrototypeHasOwnProperty,
  RegExpPrototypeExec,
  hardenRegExp,
  RegExpPrototypeSymbolReplace,
  StringPrototypeSlice,
  StringPrototypeToLowerCase
} from './util-primordials.js'

const COLORS_2 = 1
const COLORS_16 = 4
const COLORS_256 = 8
const COLORS_16m = 24

// Some entries were taken from `dircolors`
// (https://linux.die.net/man/1/dircolors). The corresponding terminals might
// support more than 16 colors, but this was not tested for.
//
// Copyright (C) 1996-2016 Free Software Foundation, Inc. Copying and
// distribution of this file, with or without modification, are permitted
// provided the copyright notice and this notice are preserved.
const TERM_ENVS: Record<string, number> = {
  eterm: COLORS_16,
  cons25: COLORS_16,
  console: COLORS_16,
  cygwin: COLORS_16,
  dtterm: COLORS_16,
  gnome: COLORS_16,
  hurd: COLORS_16,
  jfbterm: COLORS_16,
  konsole: COLORS_16,
  kterm: COLORS_16,
  mlterm: COLORS_16,
  mosh: COLORS_16m,
  putty: COLORS_16,
  st: COLORS_16,
  // http://lists.schmorp.de/pipermail/rxvt-unicode/2016q2/002261.html
  'rxvt-unicode-24bit': COLORS_16m,
  // https://bugs.launchpad.net/terminator/+bug/1030562
  terminator: COLORS_16m,
  'xterm-kitty': COLORS_16m
}

const CI_ENVS: ReadonlyArray<readonly [string, number]> = [
  ['APPVEYOR', COLORS_256],
  ['BUILDKITE', COLORS_256],
  ['CIRCLECI', COLORS_16m],
  ['DRONE', COLORS_256],
  ['GITEA_ACTIONS', COLORS_16m],
  ['GITHUB_ACTIONS', COLORS_16m],
  ['GITLAB_CI', COLORS_256],
  ['TRAVIS', COLORS_256]
]

const TERM_ENVS_REG_EXP = [
  /ansi/,
  /color/,
  /linux/,
  /direct/,
  /^con[0-9]*x[0-9]/,
  /^rxvt/,
  /^screen/,
  /^xterm/,
  /^vt100/,
  /^vt220/
]

let warned = false
function warnOnDeactivatedColors (env: any): void {
  if (warned) { return }
  let name = ''
  if (env.NODE_DISABLE_COLORS !== undefined && env.NODE_DISABLE_COLORS !== '') { name = 'NODE_DISABLE_COLORS' }
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') {
    if (name !== '') {
      name += "' and '"
    }
    name += 'NO_COLOR'
  }

  if (name !== '') {
    globalThis.process.emitWarning(
      `The '${name}' env is ignored due to the 'FORCE_COLOR' env being set.`,
      'Warning'
    )
    warned = true
  }
}

// The `getColorDepth` API got inspired by multiple sources such as
// https://github.com/chalk/supports-color,
// https://github.com/isaacs/color-support.
export function getColorDepth (env: any = globalThis.process.env): number {
  // Use level 0-3 to support the same levels as `chalk` does. This is done for
  // consistency throughout the ecosystem.
  if (env.FORCE_COLOR !== undefined) {
    switch (env.FORCE_COLOR) {
      case '':
      case '1':
      case 'true':
        warnOnDeactivatedColors(env)
        return COLORS_16
      case '2':
        warnOnDeactivatedColors(env)
        return COLORS_256
      case '3':
        warnOnDeactivatedColors(env)
        return COLORS_16m
      default:
        return COLORS_2
    }
  }

  if ((env.NODE_DISABLE_COLORS !== undefined && env.NODE_DISABLE_COLORS !== '') ||
      // See https://no-color.org/
      (env.NO_COLOR !== undefined && env.NO_COLOR !== '') ||
      // The "dumb" special terminal, as defined by terminfo, doesn't support
      // ANSI color control codes.
      // See https://invisible-island.net/ncurses/terminfo.ti.html#toc-_Specials
      env.TERM === 'dumb') {
    return COLORS_2
  }

  if (env.TMUX) {
    return COLORS_16m
  }

  // Azure DevOps
  if (ObjectPrototypeHasOwnProperty(env, 'TF_BUILD') && ObjectPrototypeHasOwnProperty(env, 'AGENT_NAME')) {
    return COLORS_16
  }

  if (ObjectPrototypeHasOwnProperty(env, 'CI')) {
    for (const [envName, colors] of CI_ENVS) {
      if (ObjectPrototypeHasOwnProperty(env, envName)) {
        return colors
      }
    }
    if (env.CI_NAME === 'codeship') {
      return COLORS_256
    }
    return COLORS_2
  }

  if ('TEAMCITY_VERSION' in env) {
    return RegExpPrototypeExec(/^(9\.(0*[1-9]\d*)\.|\d{2,}\.)/, env.TEAMCITY_VERSION) !== null
      ? COLORS_16
      : COLORS_2
  }

  switch (env.TERM_PROGRAM) {
    case 'iTerm.app':
      if (!env.TERM_PROGRAM_VERSION ||
        RegExpPrototypeExec(/^[0-2]\./, env.TERM_PROGRAM_VERSION) !== null
      ) {
        return COLORS_256
      }
      return COLORS_16m
    case 'HyperTerm':
    case 'MacTerm':
      return COLORS_16m
    case 'Apple_Terminal':
      return COLORS_256
  }

  if (env.COLORTERM === 'truecolor' || env.COLORTERM === '24bit') {
    return COLORS_16m
  }

  if (env.TERM) {
    if (RegExpPrototypeExec(/truecolor/, env.TERM) !== null) {
      return COLORS_16m
    }

    if (RegExpPrototypeExec(/^xterm-256/, env.TERM) !== null) {
      return COLORS_256
    }

    const termEnv = StringPrototypeToLowerCase(env.TERM)

    if (TERM_ENVS[termEnv]) {
      return TERM_ENVS[termEnv]
    }
    if (ArrayPrototypeSome(TERM_ENVS_REG_EXP,
      (term: RegExp) => RegExpPrototypeExec(term, termEnv) !== null)) {
      return COLORS_16
    }
  }
  // Move 16 color COLORTERM below 16m and 256
  if (env.COLORTERM) {
    return COLORS_16
  }
  return COLORS_2
}

/** Whether output to `stream` should carry colours: `FORCE_COLOR` decides when it is set, else a terminal that has more than two colours. */
export function shouldColorize (stream: any): boolean {
  if (globalThis.process.env.FORCE_COLOR !== undefined) {
    return getColorDepth() > 2
  }
  return Boolean(stream?.isTTY && (
    typeof stream.getColorDepth === 'function'
      ? stream.getColorDepth() > 2
      : true))
}

function isNodeStream (obj: any): boolean {
  return Boolean(
    obj &&
    (
      obj._readableState ||
      obj._writableState ||
      (typeof obj.write === 'function' && typeof obj.on === 'function') ||
      (typeof obj.pipe === 'function' && typeof obj.on === 'function')
    )
  )
}

function isReadableStream (obj: any): boolean {
  return !!(
    obj &&
    !isNodeStream(obj) &&
    typeof obj.pipeThrough === 'function' &&
    typeof obj.getReader === 'function' &&
    typeof obj.cancel === 'function'
  )
}

function isWritableStream (obj: any): boolean {
  return !!(
    obj &&
    !isNodeStream(obj) &&
    typeof obj.getWriter === 'function' &&
    typeof obj.abort === 'function'
  )
}

/** The shim's own `process.stdout` and `process.stderr` have `write` and no `on`, so they are named by identity. */
function isProcessStream (obj: any): boolean {
  const current = globalThis.process
  return obj !== undefined && obj !== null && (obj === current.stdout || obj === current.stderr)
}

/** Node's `ERR_INVALID_ARG_VALUE` for a `name` whose `value` is not among the allowed ones. */
function invalidArgValue (name: string, value: unknown, reason: string): TypeError & { code: string } {
  let inspected = inspect(value)
  if (inspected.length > 128) {
    inspected = `${StringPrototypeSlice(inspected, 0, 128)}...`
  }
  const type = name.includes('.') ? 'property' : 'argument'
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${type} '${name}' ${reason}. Received ${inspected}`)
}

function validateOneOf (value: unknown, name: string, oneOf: string[]): void {
  if (!ArrayPrototypeIncludes(oneOf, value)) {
    const allowed = ArrayPrototypeJoin(
      ArrayPrototypeMap(oneOf, (v: unknown) =>
        (typeof v === 'string' ? `'${v}'` : String(v))),
      ', ')
    throw invalidArgValue(name, value, 'must be one of: ' + allowed)
  }
}

function escapeStyleCode (code: number | undefined): string {
  if (code === undefined) return ''
  return `\u001b[${code}m`
}

/**
 * @param format A style name of `inspect.colors`, or an array of them.
 * @param text The text to style.
 * @param options `validateStream` (default true) checks `stream` (default `process.stdout`) and skips the codes when it is not a terminal.
 */
export function styleText (format: string | string[], text: string, { validateStream = true, stream = globalThis.process.stdout }: { validateStream?: boolean, stream?: unknown } = {}): string {
  validateString(text, 'text')
  validateBoolean(validateStream, 'options.validateStream')

  let skipColorize: boolean | undefined
  if (validateStream) {
    if (
      !isReadableStream(stream) &&
      !isWritableStream(stream) &&
      !isNodeStream(stream) &&
      !isProcessStream(stream)
    ) {
      throw invalidArgType('stream', 'an instance of ReadableStream, WritableStream, or Stream', stream)
    }

    // If the stream is falsy or should not be colorized, set skipColorize to true
    skipColorize = !shouldColorize(stream)
  }

  // If the format is not an array, convert it to an array
  const formatArray = ArrayIsArray(format) ? format : [format]

  const codes: number[][] = []
  for (const key of formatArray) {
    if (key === 'none') continue
    const formatCodes = (inspect.colors as Record<string, number[] | undefined>)[key]
    // If the format is not a valid style, throw an error
    if (formatCodes == null) {
      validateOneOf(key, 'format', ObjectKeys(inspect.colors))
    }
    if (skipColorize) continue
    ArrayPrototypePush(codes, formatCodes)
  }

  if (skipColorize) {
    return text
  }

  // Build opening codes
  let openCodes = ''
  for (let i = 0; i < codes.length; i++) {
    openCodes += escapeStyleCode(codes[i]![0])
  }

  // Process the text to handle nested styles
  let processedText: string
  if (codes.length > 0) {
    processedText = ArrayPrototypeReduce(
      codes,
      (text: string, code: number[]) => RegExpPrototypeSymbolReplace(
        // Find the reset code
        hardenRegExp(new RegExp(`\\u001b\\[${code[1]}m`, 'g')),
        text,
        (match: string, offset: number) => {
          // Check if there's more content after this reset
          if (offset + match.length < text.length) {
            if (
              code[0] === inspect.colors.dim[0] ||
              code[0] === inspect.colors.bold[0]
            ) {
              // Dim and bold are not mutually exclusive, so we need to reapply
              return `${match}${escapeStyleCode(code[0])}`
            }
            return escapeStyleCode(code[0])
          }
          return match
        }
      ),
      text
    )
  } else {
    processedText = text
  }

  // Build closing codes in reverse order
  let closeCodes = ''
  for (let i = codes.length - 1; i >= 0; i--) {
    closeCodes += escapeStyleCode(codes[i]![1])
  }

  return `${openCodes}${processedText}${closeCodes}`
}
