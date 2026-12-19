// `module.stripTypeScriptTypes`: Node 24.11.1's wrapper (lib/internal/modules/typescript.js) over the same engine, `amaro`
// 1.1.4 (MIT; its `@swc/wasm-typescript`, Apache-2.0, is compiled into it), so the output, the source map and every error
// are Node's. The engine is a 2.6 MB WebAssembly module that its package instantiates when it is first required, so it
// is required by the first call and not by the import: a bundle that never calls this function starts as fast as one
// without it. Provisional: a page limits the synchronous compile of a WebAssembly module by size, and whether a main thread
// takes this one is not measured here (a Worker has no such limit); a call that cannot build the engine fails with its error.
//
// Derived from Node, copyright Joyent, Inc. and other Node contributors.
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

import { validateBoolean, validateObject, validateString } from '../fs/validators.js'
import { codedError } from '../node-errors.js'
import { inspect } from './util.js'

/** What amaro's `transformSync` answers: the code, and a source map as JSON text when one was asked for. */
interface TransformOutput { code: string, map?: string }

/** What amaro throws for a source it cannot take: SWC's error object, its `code` telling invalid syntax from unsupported syntax. */
interface SwcError { code?: string, message: string, filename: string, startLine: number, snippet: string }

interface StripOptions { mode?: unknown, sourceMap?: unknown, sourceUrl?: unknown }

let transformSync: ((source: string, options: { mode: string, sourceMap: boolean, filename: string }) => TransformOutput) | undefined

/** Amaro's `transformSync`, required on the first call: its WebAssembly engine is built by that `require`, whose bundle form is lazy. */
function loadTypeScriptParser (): NonNullable<typeof transformSync> {
  transformSync ??= (require('amaro') as { transformSync: NonNullable<typeof transformSync> }).transformSync
  return transformSync
}

const experimentalWarnings = new Set<string>()

/** Node's `emitExperimentalWarning`: one `ExperimentalWarning` for a feature, the first time it is used. */
function emitExperimentalWarning (feature: string): void {
  if (experimentalWarnings.has(feature)) return
  experimentalWarnings.add(feature)
  const emit = (globalThis as { process?: { emitWarning?: (message: string, type: string) => void } }).process?.emitWarning
  if (typeof emit === 'function') emit.call((globalThis as { process?: unknown }).process, `${feature} is an experimental feature and might change at any time`, 'ExperimentalWarning')
}

/** `ERR_INVALID_ARG_VALUE`: `The property 'name' must be one of: a, b. Received x`, the value as `util.inspect` shows it. */
function notOneOf (name: string, allowed: readonly unknown[], value: unknown): TypeError & { code: string } {
  let inspected = inspect(value)
  if (inspected.length > 128) inspected = `${inspected.slice(0, 128)}...`
  const list = allowed.map((one) => typeof one === 'string' ? `'${one}'` : String(one)).join(', ')
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property '${name}' must be one of: ${list}. Received ${inspected}`)
}

/** A syntax error as Node words it: its stack reads `file:line`, the offending lines and a caret line before its own text. */
function syntaxError (code: 'ERR_INVALID_TYPESCRIPT_SYNTAX' | 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX', swc: SwcError): SyntaxError & { code: string } {
  const error = codedError(SyntaxError, code, swc.message)
  error.stack = `${swc.filename}:${swc.startLine}\n${swc.snippet}\n${String(error.stack)}`
  return error
}

function parseTypeScript (source: string, options: { mode: string, sourceMap: boolean, filename: string }): TransformOutput {
  const parse = loadTypeScriptParser()
  try {
    return parse(source, options)
  } catch (error) {
    switch ((error as SwcError | null | undefined)?.code) {
      case 'UnsupportedSyntax': throw syntaxError('ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX', error as SwcError)
      case 'InvalidSyntax': throw syntaxError('ERR_INVALID_TYPESCRIPT_SYNTAX', error as SwcError)
      default: {
        // The engine throws a string, or an error with no code, when something inside it goes wrong.
        const reason = typeof error === 'string' ? error : (error as Error | null | undefined)?.message
        throw codedError(Error, 'ERR_INTERNAL_ASSERTION', `${String(reason)}\nThis is caused by either a bug in Node.js or incorrect usage of Node.js internals.\nPlease open an issue with this stack trace at https://github.com/nodejs/node/issues\n`)
      }
    }
  }
}

/** The UTF-8 bytes of a text as base64, in slices that `String.fromCharCode` takes. */
function base64OfText (text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary)
}

/**
 * The code with its source map as a base64 data URL comment (RFC 4648 section 4, not base64url). The comment is joined with
 * `+`, not written in a template literal: a bundler prints a template with real line breaks, which would leave a line of this
 * bundle that starts with a source map comment, and a tool reading a bundle's source map would take it for the bundle's own.
 */
function addSourceMap (code: string, sourceMap: string): string {
  return code + '\n\n//# sourceMappingURL=data:application/json;base64,' + base64OfText(sourceMap)
}

const EMPTY_OPTIONS: StripOptions = Object.freeze({})

/**
 * Type annotations removed from TypeScript text: `mode: 'strip'` (the default) blanks each with spaces, so every
 * position stays, and refuses what needs code (`enum`, `namespace`, parameter properties); `'transform'` compiles them.
 * `sourceMap` (transform only) appends the map as a data URL, and `sourceUrl` a `//# sourceURL=` comment.
 */
export function stripTypeScriptTypes (code: string, options: StripOptions = EMPTY_OPTIONS): string {
  emitExperimentalWarning('stripTypeScriptTypes')
  validateString(code, 'code')
  validateObject(options, 'options')

  const {
    sourceMap = false,
    sourceUrl = ''
  } = options
  const { mode = 'strip' } = options
  if (mode !== 'strip' && mode !== 'transform') throw notOneOf('options.mode', ['strip', 'transform'], mode)
  validateBoolean(sourceMap, 'options.sourceMap')
  validateString(sourceUrl, 'options.sourceUrl')
  if (mode === 'strip' && sourceMap !== false) throw notOneOf('options.sourceMap', [false, undefined], sourceMap)

  // Amaro's name for the mode: `process.features.typescript` says `strip`, its parser expects `strip-only`.
  const transformed = parseTypeScript(code, { mode: mode === 'strip' ? 'strip-only' : mode, sourceMap: sourceMap as boolean, filename: sourceUrl as string })
  if (transformed.map) return addSourceMap(transformed.code, transformed.map)
  if (sourceUrl) return `${transformed.code}\n\n//# sourceURL=${sourceUrl as string}`
  return transformed.code
}
