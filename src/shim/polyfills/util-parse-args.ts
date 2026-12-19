// `util.parseArgs`, Node 24.11.1's own parser (lib/internal/util/parse_args/parse_args.js and utils.js): `options` (`type`,
// `short`, `multiple`, `default`), `strict`, `allowPositionals`, `allowNegative`, `tokens` and `args`, with every
// `ERR_PARSE_ARGS_*`, `ERR_INVALID_ARG_TYPE` and `ERR_INVALID_ARG_VALUE` worded as Node words it. Node's primordials are
// written as the intrinsics they hold, so an argument that is no string (a number in `args`) is coerced as it is there.
// With no `args`, the parser reads `process.argv` as Node does, which is empty here: an app that wants arguments passes them.
//
// Copyright Node.js contributors. All rights reserved.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to
// deal in the Software without restriction, including without limitation the
// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
// sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
// FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
// IN THE SOFTWARE.

import { receivedText } from '../arg-errors.js'
import { codedError } from '../node-errors.js'

// A parser reads properties of whatever the caller passed, as Node's does, so its operands are `any` where it does.
/* eslint-disable @typescript-eslint/no-explicit-any */

/** One option of the `options` object. */
export interface ParseArgsOptionConfig {
  type: 'string' | 'boolean'
  short?: string
  multiple?: boolean
  default?: string | boolean | string[] | boolean[]
}

/** What `parseArgs` takes. */
export interface ParseArgsConfig {
  args?: readonly string[]
  options?: { [longOption: string]: ParseArgsOptionConfig }
  strict?: boolean
  allowPositionals?: boolean
  allowNegative?: boolean
  tokens?: boolean
}

/** The tokens `parseArgs` returns when `tokens` is true. */
export type ParseArgsToken =
  | { kind: 'option', name: string, rawName: string, index: number, value: string | undefined, inlineValue: boolean | undefined }
  | { kind: 'positional', index: number, value: string }
  | { kind: 'option-terminator', index: number }

/** What `parseArgs` answers: `values` has no prototype. */
export interface ParsedArgs {
  values: { [longOption: string]: string | boolean | Array<string | boolean> | undefined }
  positionals: string[]
  tokens?: ParseArgsToken[]
}

const hasOwn = (value: unknown, key: PropertyKey): boolean => Object.prototype.hasOwnProperty.call(value, key)
const charAt = (value: unknown, index: number): string => Reflect.apply(String.prototype.charAt, value, [index]) as string
const startsWith = (value: unknown, search: string): boolean => Reflect.apply(String.prototype.startsWith, value, [search]) as boolean
const includesFrom = (value: unknown, search: string, position: number): boolean => Reflect.apply(String.prototype.includes, value, [search, position]) as boolean
const indexOfChar = (value: unknown, search: string): number => Reflect.apply(String.prototype.indexOf, value, [search]) as number
const sliceOf = (value: unknown, start: number, end?: number): string => Reflect.apply(String.prototype.slice, value, end === undefined ? [start] : [start, end]) as string

const kEmptyObject: object = Object.freeze(Object.create(null) as object)

// --- Errors and validators, as internal/errors and internal/validators have them ---------------------------------------

const META = [
  '\\x00', '\\x01', '\\x02', '\\x03', '\\x04', '\\x05', '\\x06', '\\x07', '\\b', '\\t', '\\n', '\\x0B', '\\f', '\\r', '\\x0E', '\\x0F',
  '\\x10', '\\x11', '\\x12', '\\x13', '\\x14', '\\x15', '\\x16', '\\x17', '\\x18', '\\x19', '\\x1A', '\\x1B', '\\x1C', '\\x1D', '\\x1E', '\\x1F'
]
const metaOf = (code: number): string | undefined => {
  if (code < 32) return META[code]
  if (code === 39) return "\\'"
  if (code === 92) return '\\\\'
  if (code >= 127 && code <= 159) return `\\x${code.toString(16).toUpperCase().padStart(2, '0')}`
  return undefined
}
const ESCAPE_ALL = /[\x00-\x1f\x27\x5c\x7f-\x9f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g // eslint-disable-line no-control-regex
const ESCAPE_NOT_QUOTE = /[\x00-\x1f\x5c\x7f-\x9f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g // eslint-disable-line no-control-regex

/** A string as `util.inspect` shows it: single quotes unless it holds one, then double, then backticks, control characters escaped. */
function quoteString (text: string): string {
  let quote = "'"
  let pattern = ESCAPE_ALL
  if (text.includes("'")) {
    if (!text.includes('"')) quote = '"'
    else if (!text.includes('`') && !text.includes('${')) quote = '`'
    if (quote !== "'") pattern = ESCAPE_NOT_QUOTE
  }
  const escaped = text.replace(pattern, (match) => metaOf(match.charCodeAt(0)) ?? `\\u${match.charCodeAt(0).toString(16)}`)
  return `${quote}${escaped}${quote}`
}

/** `util.inspect(text)`: a string over 76 characters is cut into one quoted piece per line, joined by ` +` and a new line. */
function inspectString (text: string): string {
  if (text.length > 16 && text.length > 76) return text.split(/(?<=\n)/).map(quoteString).join(' +\n  ')
  return quoteString(text)
}

function argTypeError (name: string, expected: string, value: unknown): TypeError & { code: string } {
  const noun = name.includes('.') ? 'property' : 'argument'
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" ${noun} must be ${expected}. ${receivedText(value)}`)
}

function argValueError (name: string, value: string, reason: string): TypeError & { code: string } {
  let inspected = inspectString(value)
  if (inspected.length > 128) inspected = `${inspected.slice(0, 128)}...`
  const noun = name.includes('.') ? 'property' : 'argument'
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${noun} '${name}' ${reason}. Received ${inspected}`)
}

function validateArray (value: unknown, name: string): asserts value is unknown[] {
  if (!Array.isArray(value)) throw argTypeError(name, 'an instance of Array', value)
}

function validateBoolean (value: unknown, name: string): asserts value is boolean {
  if (typeof value !== 'boolean') throw argTypeError(name, 'of type boolean', value)
}

function validateObject (value: unknown, name: string): asserts value is object {
  if (value === null || Array.isArray(value)) throw argTypeError(name, 'of type object', value)
  if (typeof value !== 'object') throw argTypeError(name, 'of type object', value)
}

function validateString (value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw argTypeError(name, 'of type string', value)
}

function validateStringArray (value: unknown, name: string): void {
  validateArray(value, name)
  for (let i = 0; i < value.length; ++i) {
    if (typeof value[i] !== 'string') throw argTypeError(`${name}[${i}]`, 'of type string', value[i])
  }
}

function validateBooleanArray (value: unknown, name: string): void {
  validateArray(value, name)
  for (let i = 0; i < value.length; ++i) {
    if (value[i] !== true && value[i] !== false) throw argTypeError(`${name}[${i}]`, 'of type boolean', value[i])
  }
}

function validateUnion (value: unknown, name: string, union: string[]): void {
  if (!union.includes(value as string)) throw argTypeError(name, `('${union.join('|')}')`, value)
}

/** An argument as `%s` of Node's message formatter shows it: a string as it is, `-0` and a bigint as numbers are written. */
function shownArgument (value: unknown): string {
  if (typeof value === 'bigint') return `${value}n`
  if (Object.is(value, -0)) return '-0'
  return String(value)
}

const parseArgsError = (code: string, message: string): TypeError & { code: string } => codedError(TypeError, code, message)

// --- internal/util/parse_args/utils ---------------------------------------------------------------------------------

/** The named property, but only if it is an own property. */
function objectGetOwn (obj: any, prop: string): any {
  if (hasOwn(obj, prop)) return obj[prop]
  return undefined
}

/** The named property of an option's config, but only if both are own properties. */
function optionsGetOwn (options: any, longOption: string, prop: string): any {
  if (hasOwn(options, longOption)) return objectGetOwn(options[longOption], prop)
  return undefined
}

/** Whether the argument may be used as an option value: anything but a missing one, greedy as Node is (`-v` and `--foo` too). */
function isOptionValue (value: any): boolean {
  if (value == null) return false
  return true
}

/** Whether a value looks like an option the person forgot the argument of (`--port --verbose` for a string `port`). */
function isOptionLikeValue (value: any): boolean {
  if (value == null) return false
  return value.length > 1 && charAt(value, 0) === '-'
}

/** `-f`. */
function isLoneShortOption (arg: any): boolean {
  return arg.length === 2 &&
    charAt(arg, 0) === '-' &&
    charAt(arg, 1) !== '-'
}

/** `--foo`, not `--foo=bar`. */
function isLoneLongOption (arg: any): boolean {
  return arg.length > 2 &&
    startsWith(arg, '--') &&
    !includesFrom(arg, '=', 3)
}

/** `--foo=bar`. */
function isLongOptionAndValue (arg: any): boolean {
  return arg.length > 2 &&
    startsWith(arg, '--') &&
    includesFrom(arg, '=', 3)
}

/**
 * `-abc`: options without option-arguments, followed by at most one that takes one. `-fb` for a string `f` is an option
 * and its value, not a group.
 */
function isShortOptionGroup (arg: any, options: object): boolean {
  if (arg.length <= 2) return false
  if (charAt(arg, 0) !== '-') return false
  if (charAt(arg, 1) === '-') return false

  const firstShort = charAt(arg, 1)
  const longOption = findLongOptionForShort(firstShort, options)
  return optionsGetOwn(options, longOption, 'type') !== 'string'
}

/** `-fFILE` for a string option `f`. */
function isShortOptionAndValue (arg: any, options: object): boolean {
  validateObject(options, 'options')

  if (arg.length <= 2) return false
  if (charAt(arg, 0) !== '-') return false
  if (charAt(arg, 1) === '-') return false

  const shortOption = charAt(arg, 1)
  const longOption = findLongOptionForShort(shortOption, options)
  return optionsGetOwn(options, longOption, 'type') === 'string'
}

/** The long option a short one is configured for, or the short one itself when none is. */
function findLongOptionForShort (shortOption: string, options: object): string {
  validateObject(options, 'options')
  const longOptionEntry = Object.entries(options).find(([, optionConfig]) => objectGetOwn(optionConfig, 'short') === shortOption)
  return longOptionEntry?.[0] ?? shortOption
}

/** Whether an option has a default and nothing in the arguments set it. */
function useDefaultValueOption (longOption: string, optionConfig: object, values: any): boolean {
  return objectGetOwn(optionConfig, 'default') !== undefined &&
    values[longOption] === undefined
}

// --- internal/util/parse_args/parse_args ----------------------------------------------------------------------------

/** Where Node slices `process.argv` for the person's arguments: after the script, or after the executable under `-e`, `-p`. */
function getMainArgs (): string[] {
  const { execArgv, argv } = globalThis.process
  if (execArgv.includes('-e') ||
      execArgv.includes('--eval') ||
      execArgv.includes('-p') ||
      execArgv.includes('--print')) {
    return argv.slice(1)
  }
  return argv.slice(2)
}

/** In strict mode, a value that looks like an option is refused as the argument of an option that wants one (`--foo --bar`). */
function checkOptionLikeValue (token: any): void {
  if (!token.inlineValue && isOptionLikeValue(token.value)) {
    // Only show short example if user used short option.
    const example = startsWith(token.rawName, '--')
      ? `'${token.rawName}=-XYZ'`
      : `'--${token.name}=-XYZ' or '${token.rawName}-XYZ'`
    const errorMessage = `Option '${token.rawName}' argument is ambiguous.
Did you forget to specify the option argument for '${token.rawName}'?
To specify an option argument starting with a dash use ${example}.`
    throw parseArgsError('ERR_PARSE_ARGS_INVALID_OPTION_VALUE', errorMessage)
  }
}

function unknownOption (option: string, allowPositionals: boolean): TypeError & { code: string } {
  const suggestDashDash = allowPositionals
    ? '. To specify a positional ' +
      "argument starting with a '-', place it at the end of the command after " +
      `'--', as in '-- ${JSON.stringify(option)}`
    : ''
  return parseArgsError('ERR_PARSE_ARGS_UNKNOWN_OPTION', `Unknown option '${option}'${suggestDashDash}`)
}

/** In strict mode, throw for an unknown option, a string option with no value and a boolean option with one. */
function checkOptionUsage (config: { options: any, allowPositionals: boolean, allowNegative: boolean }, token: any): void {
  let tokenName: string = token.name
  if (!hasOwn(config.options, tokenName)) {
    // Check for negated boolean option.
    if (config.allowNegative && startsWith(tokenName, 'no-')) {
      tokenName = sliceOf(tokenName, 3)
      if (!hasOwn(config.options, tokenName) || optionsGetOwn(config.options, tokenName, 'type') !== 'boolean') {
        throw unknownOption(token.rawName, config.allowPositionals)
      }
    } else {
      throw unknownOption(token.rawName, config.allowPositionals)
    }
  }

  const short = optionsGetOwn(config.options, tokenName, 'short')
  const shortAndLong = `${short ? `-${short}, ` : ''}--${tokenName}`
  const type = optionsGetOwn(config.options, tokenName, 'type')
  if (type === 'string' && typeof token.value !== 'string') {
    throw parseArgsError('ERR_PARSE_ARGS_INVALID_OPTION_VALUE', `Option '${shortAndLong} <value>' argument missing`)
  }
  // (Idiomatic test for undefined||null, expecting undefined.)
  if (type === 'boolean' && token.value != null) {
    throw parseArgsError('ERR_PARSE_ARGS_INVALID_OPTION_VALUE', `Option '${shortAndLong}' does not take an argument`)
  }
}

/** Store the option's value in `values`: an array for a `multiple` option, `true` for a flag, `false` for `--no-foo`. */
function storeOption (token: any, options: any, values: any, allowNegative: boolean): void {
  let longOption: string = token.name
  let optionValue = token.value
  if (longOption === '__proto__') {
    return // No. Just no.
  }

  if (allowNegative && startsWith(longOption, 'no-') && optionValue === undefined) {
    // Boolean option negation: --no-foo
    longOption = sliceOf(longOption, 3)
    token.name = longOption
    optionValue = false
  }

  // We store based on the option value rather than option type,
  // preserving the users intent for author to deal with.
  const newValue = optionValue ?? true
  if (optionsGetOwn(options, longOption, 'multiple')) {
    // Always store value in array, including for boolean.
    // values[longOption] starts out not present,
    // first value is added as new array [newValue],
    // subsequent values are pushed to existing array.
    // (note: values has null prototype, so simpler usage)
    if (values[longOption]) {
      values[longOption].push(newValue)
    } else {
      values[longOption] = [newValue]
    }
  } else {
    values[longOption] = newValue
  }
}

/** Store the default of an option nothing set. */
function storeDefaultOption (longOption: string, optionValue: unknown, values: any): void {
  if (longOption === '__proto__') {
    return // No. Just no.
  }

  values[longOption] = optionValue
}

/** Turn the arguments into tokens: an option (with its value, if any), a positional, or the option terminator. */
function argsToTokens (args: readonly string[], options: object): ParseArgsToken[] {
  const tokens: any[] = []
  let index = -1
  let groupCount = 0

  const remainingArgs: any[] = args.slice()
  while (remainingArgs.length > 0) {
    const arg = remainingArgs.shift()
    const nextArg = remainingArgs[0]
    if (groupCount > 0) groupCount--
    else index++

    // Check if `arg` is an options terminator.
    // Guideline 10 in https://pubs.opengroup.org/onlinepubs/9699919799/basedefs/V1_chap12.html
    if (arg === '--') {
      // Everything after a bare '--' is considered a positional argument.
      tokens.push({ kind: 'option-terminator', index })
      for (const rest of remainingArgs) tokens.push({ kind: 'positional', index: ++index, value: rest })
      break // Finished processing args, leave while loop.
    }

    if (isLoneShortOption(arg)) {
      // e.g. '-f'
      const shortOption = charAt(arg, 1)
      const longOption = findLongOptionForShort(shortOption, options)
      let value
      let inlineValue
      if (optionsGetOwn(options, longOption, 'type') === 'string' &&
          isOptionValue(nextArg)) {
        // e.g. '-f', 'bar'
        value = remainingArgs.shift()
        inlineValue = false
      }
      tokens.push({ kind: 'option', name: longOption, rawName: arg, index, value, inlineValue })
      if (value != null) ++index
      continue
    }

    if (isShortOptionGroup(arg, options)) {
      // Expand -fXzy to -f -X -z -y
      const expanded: string[] = []
      for (let index = 1; index < arg.length; index++) {
        const shortOption = charAt(arg, index)
        const longOption = findLongOptionForShort(shortOption, options)
        if (optionsGetOwn(options, longOption, 'type') !== 'string' ||
          index === arg.length - 1) {
          // Boolean option, or last short in group. Well formed.
          expanded.push(`-${shortOption}`)
        } else {
          // String option in middle. Yuck.
          // Expand -abfFILE to -a -b -fFILE
          expanded.push(`-${sliceOf(arg, index)}`)
          break // finished short group
        }
      }
      remainingArgs.unshift(...expanded)
      groupCount = expanded.length
      continue
    }

    if (isShortOptionAndValue(arg, options)) {
      // e.g. -fFILE
      const shortOption = charAt(arg, 1)
      const longOption = findLongOptionForShort(shortOption, options)
      const value = sliceOf(arg, 2)
      tokens.push({ kind: 'option', name: longOption, rawName: `-${shortOption}`, index, value, inlineValue: true })
      continue
    }

    if (isLoneLongOption(arg)) {
      // e.g. '--foo'
      const longOption = sliceOf(arg, 2)
      let value
      let inlineValue
      if (optionsGetOwn(options, longOption, 'type') === 'string' &&
          isOptionValue(nextArg)) {
        // e.g. '--foo', 'bar'
        value = remainingArgs.shift()
        inlineValue = false
      }
      tokens.push({ kind: 'option', name: longOption, rawName: arg, index, value, inlineValue })
      if (value != null) ++index
      continue
    }

    if (isLongOptionAndValue(arg)) {
      // e.g. --foo=bar
      const equalIndex = indexOfChar(arg, '=')
      const longOption = sliceOf(arg, 2, equalIndex)
      const value = sliceOf(arg, equalIndex + 1)
      tokens.push({ kind: 'option', name: longOption, rawName: `--${longOption}`, index, value, inlineValue: true })
      continue
    }

    tokens.push({ kind: 'positional', index, value: arg })
  }
  return tokens
}

/**
 * Parses command-line arguments as Node's `util.parseArgs` does. An arrow, like Node's: it is no constructor and has no
 * `prototype`.
 */
export const parseArgs = (config: ParseArgsConfig = kEmptyObject as ParseArgsConfig): ParsedArgs => {
  const args = objectGetOwn(config, 'args') ?? getMainArgs()
  const strict = objectGetOwn(config, 'strict') ?? true
  const allowPositionals = objectGetOwn(config, 'allowPositionals') ?? !strict
  const returnTokens = objectGetOwn(config, 'tokens') ?? false
  const allowNegative = objectGetOwn(config, 'allowNegative') ?? false
  const options = objectGetOwn(config, 'options') ?? { __proto__: null }
  // Bundle these up for passing to strict-mode checks.
  const parseConfig = { args, strict, options, allowPositionals, allowNegative }

  // Validate input configuration.
  validateArray(args, 'args')
  validateBoolean(strict, 'strict')
  validateBoolean(allowPositionals, 'allowPositionals')
  validateBoolean(returnTokens, 'tokens')
  validateBoolean(allowNegative, 'allowNegative')
  validateObject(options, 'options')
  for (const [longOption, optionConfig] of Object.entries(options)) {
    validateObject(optionConfig, `options.${longOption}`)

    // type is required
    const optionType = objectGetOwn(optionConfig, 'type')
    validateUnion(optionType, `options.${longOption}.type`, ['string', 'boolean'])

    if (hasOwn(optionConfig, 'short')) {
      const shortOption = (optionConfig as { short: unknown }).short
      validateString(shortOption, `options.${longOption}.short`)
      if (shortOption.length !== 1) {
        throw argValueError(`options.${longOption}.short`, shortOption, 'must be a single character')
      }
    }

    const multipleOption = objectGetOwn(optionConfig, 'multiple')
    if (hasOwn(optionConfig, 'multiple')) {
      validateBoolean(multipleOption, `options.${longOption}.multiple`)
    }

    const defaultValue = objectGetOwn(optionConfig, 'default')
    if (defaultValue !== undefined) {
      let validator: ((value: unknown, name: string) => void) | undefined
      switch (optionType) {
        case 'string':
          validator = multipleOption ? validateStringArray : validateString
          break

        case 'boolean':
          validator = multipleOption ? validateBooleanArray : validateBoolean
          break
      }
      validator!(defaultValue, `options.${longOption}.default`)
    }
  }

  // Phase 1: identify tokens
  const tokens = argsToTokens(args as readonly string[], options)

  // Phase 2: process tokens into parsed option values and positionals
  const result: ParsedArgs = {
    values: Object.create(null) as ParsedArgs['values'],
    positionals: []
  }
  if (returnTokens) {
    result.tokens = tokens
  }
  for (const token of tokens) {
    if (token.kind === 'option') {
      if (strict) {
        checkOptionUsage(parseConfig, token)
        checkOptionLikeValue(token)
      }
      storeOption(token, options, result.values, parseConfig.allowNegative)
    } else if (token.kind === 'positional') {
      if (!allowPositionals) {
        throw parseArgsError('ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL', `Unexpected argument '${shownArgument(token.value)}'. This command does not take positional arguments`)
      }
      result.positionals.push(token.value)
    }
  }

  // Phase 3: fill in default values for missing args
  for (const [longOption, optionConfig] of Object.entries(options)) {
    const mustSetDefault = useDefaultValueOption(longOption, optionConfig as object, result.values)
    if (mustSetDefault) {
      storeDefaultOption(longOption, objectGetOwn(optionConfig, 'default'), result.values)
    }
  }

  return result
}
