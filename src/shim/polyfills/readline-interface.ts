// Node 24.11.1's `readline.Interface` (lib/readline.js and lib/internal/readline/interface.js): the object that reads a
// stream line by line, or, over a terminal, edits a line with a prompt, history, completion and a kill ring. Node's
// primordials are written as the methods they call, its validators and errors as this package's own, and the helper
// modules it requires are the ports beside this one (readline-utils.ts, readline-callbacks.ts, readline-keypress.ts,
// readline-history.ts, string-width.ts).
//
// Node builds the interface in three layers and so does this file, since `repl` and `readline/promises` inherit from
// different ones:
// - `InterfaceConstructor`, a plain function that `Interface.call(this, ...)` runs on any object: what `repl` does.
// - `BaseInterface` (the class Node's internal module names `Interface`), the methods under symbol keys, with the
//   asynchronous completer: what `readline/promises` extends.
// - `Interface`, the function `readline.Interface` is: callable without `new`, with the underscore names the legacy
//   interface had (`_ttyWrite`, `_refreshLine`, ...) as plain methods that read and replace the symbol-keyed ones, and
//   the callback form of the completer.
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

/* eslint-disable @typescript-eslint/no-explicit-any -- the streams an interface reads and writes are whatever object has the methods Node calls on them */

import { EventEmitter } from 'events'
import { inspect } from 'util'
import { StringDecoder } from 'string_decoder'
import { addAbortListener } from './events-abort.js'
import { kFirstEventParam } from './events-on.js'
import { AbortError, invalidArgType, nodeError, outOfRange, validateAbortSignal, validateString } from './events-validate.js'
import { clearScreenDown, cursorTo, moveCursor } from './readline-callbacks.js'
import { ReplHistory, type ReplHistoryContext } from './readline-history.js'
import { emitKeypressEvents } from './readline-keypress.js'
import { kSawKeyPress } from './readline-symbols.js'
import { charLengthAt, charLengthLeft, commonPrefix, kSubstringSearch } from './readline-utils.js'
import { getStringWidth, stripVTControlCharacters } from './string-width.js'

/** What `emitKeys` makes of a keypress: the fields `_ttyWrite` reads. */
export interface Key {
  sequence?: string | undefined
  name?: string | undefined
  ctrl?: boolean | undefined
  meta?: boolean | undefined
  shift?: boolean | undefined
  code?: string | undefined
}

/** The options object `createInterface` takes in place of the four positional arguments. */
export interface InterfaceOptions {
  input: any
  output?: any
  completer?: ((line: string, callback?: (error: unknown, result: [string[], string]) => void) => unknown) | undefined
  terminal?: boolean | undefined
  history?: string[] | undefined
  historySize?: number | undefined
  removeHistoryDuplicates?: boolean | undefined
  prompt?: string | undefined
  crlfDelay?: number | undefined
  escapeCodeTimeout?: number | undefined
  tabSize?: number | undefined
  signal?: AbortSignal | undefined
  onHistoryFileLoaded?: ((error: Error | null, repl?: unknown) => void) | undefined
}

const kMaxUndoRedoStackSize = 2048
const kMincrlfDelay = 100
/**
 * The end of a line is signaled by either one of the following:
 *  - \r\n
 *  - \n
 *  - \r followed by something other than \n
 *  - \u2028 (Unicode 'LINE SEPARATOR')
 *  - \u2029 (Unicode 'PARAGRAPH SEPARATOR')
 */
const lineEnding = /\r?\n|\r(?!\n)|\u2028|\u2029/g

const kLineObjectStream = Symbol('line object stream')
export const kQuestionCancel = Symbol('kQuestionCancel')
export const kQuestion = Symbol('kQuestion')

// GNU readline library - keyseq-timeout is 500ms (default)
const ESCAPE_CODE_TIMEOUT = 500

// Max length of the kill ring
const kMaxLengthOfKillRing = 32

export const kMultilinePrompt = Symbol('| ')

export const kAddHistory = Symbol('_addHistory')
const kBeforeEdit = Symbol('_beforeEdit')
export const kDecoder = Symbol('_decoder')
export const kDeleteLeft = Symbol('_deleteLeft')
export const kDeleteLineLeft = Symbol('_deleteLineLeft')
export const kDeleteLineRight = Symbol('_deleteLineRight')
export const kDeleteRight = Symbol('_deleteRight')
export const kDeleteWordLeft = Symbol('_deleteWordLeft')
export const kDeleteWordRight = Symbol('_deleteWordRight')
export const kGetDisplayPos = Symbol('_getDisplayPos')
export const kHistoryNext = Symbol('_historyNext')
const kMoveDownOrHistoryNext = Symbol('_moveDownOrHistoryNext')
export const kHistoryPrev = Symbol('_historyPrev')
const kMoveUpOrHistoryPrev = Symbol('_moveUpOrHistoryPrev')
export const kInsertString = Symbol('_insertString')
export const kLine = Symbol('_line')
export const kLine_buffer = Symbol('_line_buffer')
const kKillRing = Symbol('_killRing')
const kKillRingCursor = Symbol('_killRingCursor')
export const kMoveCursor = Symbol('_moveCursor')
export const kNormalWrite = Symbol('_normalWrite')
export const kOldPrompt = Symbol('_oldPrompt')
export const kOnLine = Symbol('_onLine')
export const kSetLine = Symbol('_setLine')
export const kPreviousKey = Symbol('_previousKey')
export const kPrompt = Symbol('_prompt')
const kPushToKillRing = Symbol('_pushToKillRing')
const kPushToUndoStack = Symbol('_pushToUndoStack')
export const kQuestionCallback = Symbol('_questionCallback')
export const kLastCommandErrored = Symbol('_lastCommandErrored')
export const kQuestionReject = Symbol('_questionReject')
const kRedo = Symbol('_redo')
const kRedoStack = Symbol('_redoStack')
export const kRefreshLine = Symbol('_refreshLine')
export const kSawReturnAt = Symbol('_sawReturnAt')
export const kSetRawMode = Symbol('_setRawMode')
export const kTabComplete = Symbol('_tabComplete')
export const kTabCompleter = Symbol('_tabCompleter')
export const kTtyWrite = Symbol('_ttyWrite')
const kUndo = Symbol('_undo')
const kUndoStack = Symbol('_undoStack')
export const kIsMultiline = Symbol('_isMultiline')
export const kWordLeft = Symbol('_wordLeft')
export const kWordRight = Symbol('_wordRight')
export const kWriteToOutput = Symbol('_writeToOutput')
const kYank = Symbol('_yank')
const kYanking = Symbol('_yanking')
const kYankPop = Symbol('_yankPop')
const kSavePreviousState = Symbol('_savePreviousState')
export const kRestorePreviousState = Symbol('_restorePreviousState')
const kPreviousLine = Symbol('_previousLine')
const kPreviousCursor = Symbol('_previousCursor')
const kPreviousCursorCols = Symbol('_previousCursorCols')
const kMultilineMove = Symbol('_multilineMove')
const kPreviousPrevRows = Symbol('_previousPrevRows')
export const kAddNewLineOnTTY = Symbol('_addNewLineOnTTY')

export { kSawKeyPress }

/** `Date.now` as it was when this module loaded, which an app's clock stand-in cannot change: Node reads its primordial. */
const dateNow = Date.now

/** What Node's `kEmptyObject` is: a frozen object with no prototype, standing for options nobody gave. */
const kEmptyObject: Record<string, any> = Object.freeze(Object.create(null) as Record<string, any>)

/** Node's `ERR_INVALID_ARG_VALUE`: `The argument 'name' <reason>. Received <value>`, a property for a dotted name. */
function invalidArgValue (name: string, value: unknown, reason = 'is invalid'): TypeError & { code: string } {
  let inspected = inspect(value)
  if (inspected.length > 128) inspected = `${inspected.slice(0, 128)}...`
  const type = name.includes('.') ? 'property' : 'argument'
  return nodeError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${type} '${name}' ${reason}. Received ${inspected}`)
}

/** Node's `ERR_USE_AFTER_CLOSE`. */
function useAfterClose (subject: string): Error & { code: string } {
  return nodeError(Error, 'ERR_USE_AFTER_CLOSE', `${subject} was closed`)
}

/** Node's `validateUint32`: a whole number from 0 (1 when `positive`) to 2^32 - 1. */
function validateUint32 (value: unknown, name: string, positive = false): void {
  if (typeof value !== 'number') throw invalidArgType(name, 'number', value)
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value)
  const min = positive ? 1 : 0
  const max = 4_294_967_295
  if (value < min || value > max) throw outOfRange(name, `>= ${min} && <= ${max}`, value)
}

/** The fields the constructor puts on an interface, which the methods below read and write. */
interface InterfaceFields {
  [kSawReturnAt]: number
  [kSawKeyPress]: boolean
  [kPreviousKey]: Key | null
  [kIsMultiline]: boolean
  [kSubstringSearch]: string | null
  [kUndoStack]: Array<{ text: string, cursor: number }>
  [kRedoStack]: Array<{ text: string, cursor: number }>
  [kPreviousCursorCols]: number
  [kKillRing]: string[]
  [kKillRingCursor]: number
  [kYanking]: boolean
  [kLineObjectStream]: AsyncIterableIterator<string> | undefined
  [kPrompt]: string
  [kLine_buffer]: string | null | undefined
  [kDecoder]: any
  [kOldPrompt]: string
  [kQuestionCallback]: ((answer: string) => void) | null | undefined
  [kQuestionReject]: ((reason: unknown) => void) | undefined
  [kLastCommandErrored]: boolean | undefined
  [kPreviousLine]: string
  [kPreviousCursor]: number
  [kPreviousPrevRows]: number | undefined
  isCompletionEnabled: boolean
  escapeCodeTimeout: number
  tabSize: number
  historyManager: any
  history: string[]
  historyIndex: number
  readonly historySize: number
  readonly isFlushing: boolean
  line: string
  output: any
  input: any
  crlfDelay: number
  completer: ((line: string, callback?: any) => any) | undefined
  terminal: boolean
  cursor: number
  prevRows: number | undefined
  paused: boolean | undefined
  closed: boolean | undefined
}

/** What `_ttyWrite` does with a key that has no binding: the text it carries is inserted, a line ending in it submitting the line before it. */
function insertTyped (rl: { [kInsertString]: (text: string) => void, [kLine]: () => void }, s: unknown): void {
  if (typeof s === 'string' && s) {
    // Erase state of previous searches.
    lineEnding.lastIndex = 0
    let nextMatch
    // Keep track of the end of the last match.
    let lastIndex = 0
    while ((nextMatch = lineEnding.exec(s)) !== null) {
      rl[kInsertString](s.slice(lastIndex, nextMatch.index));
      ({ lastIndex } = lineEnding)
      rl[kLine]()
      // Restore lastIndex as the call to kLine could have mutated it.
      lineEnding.lastIndex = lastIndex
    }
    // This ensures that the last line is written if it doesn't end in a newline.
    // Note that the last line may be the first line, in which case this still works.
    rl[kInsertString](s.slice(lastIndex))
  }
}

/** The constructor's own prototype is an emitter's; its instances are emitters. */
type EmitterMembers = EventEmitter

function InterfaceConstructor (this: InterfaceFields & EmitterMembers & BaseMethods, input?: any, output?: any, completer?: any, terminal?: any): void {
  this[kSawReturnAt] = 0
  // TODO(BridgeAR): Document this property. The name is not ideal, so we
  // might want to expose an alias and document that instead.
  this.isCompletionEnabled = true
  this[kSawKeyPress] = false
  this[kPreviousKey] = null
  this.escapeCodeTimeout = ESCAPE_CODE_TIMEOUT
  this.tabSize = 8

  Reflect.apply(EventEmitter as unknown as (...args: unknown[]) => unknown, this, [])

  let crlfDelay: number | undefined
  let prompt = '> '
  let signal: AbortSignal | undefined

  if (input?.input) {
    // An options object was given
    output = input.output
    completer = input.completer
    terminal = input.terminal
    signal = input.signal

    // It is possible to configure the history through the input object
    const historySize = input.historySize
    const history = input.history
    const removeHistoryDuplicates = input.removeHistoryDuplicates

    if (input.tabSize !== undefined) {
      validateUint32(input.tabSize, 'tabSize', true)
      this.tabSize = input.tabSize
    }
    if (input.prompt !== undefined) {
      prompt = input.prompt
    }
    if (input.escapeCodeTimeout !== undefined) {
      if (Number.isFinite(input.escapeCodeTimeout)) {
        this.escapeCodeTimeout = input.escapeCodeTimeout
      } else {
        throw invalidArgValue('input.escapeCodeTimeout', this.escapeCodeTimeout)
      }
    }

    if (signal) {
      validateAbortSignal(signal, 'options.signal')
    }

    crlfDelay = input.crlfDelay
    input = input.input

    input.size = historySize
    input.history = history
    input.removeHistoryDuplicates = removeHistoryDuplicates
  }

  this.setupHistoryManager(input)

  if (completer !== undefined && typeof completer !== 'function') {
    throw invalidArgValue('completer', completer)
  }

  // Backwards compat; check the isTTY prop of the output stream
  //  when `terminal` was not specified
  if (terminal === undefined && !(output === null || output === undefined)) {
    terminal = !!output.isTTY
  }

  const self = this

  this.line = ''
  this[kIsMultiline] = false
  this[kSubstringSearch] = null
  this.output = output
  this.input = input
  this[kUndoStack] = []
  this[kRedoStack] = []
  this[kPreviousCursorCols] = -1

  // The kill ring is a global list of blocks of text that were previously
  // killed (deleted). If its size exceeds kMaxLengthOfKillRing, the oldest
  // element will be removed to make room for the latest deletion. With kill
  // ring, users are able to recall (yank) or cycle (yank pop) among previously
  // killed texts, quite similar to the behavior of Emacs.
  this[kKillRing] = []
  this[kKillRingCursor] = 0

  this.crlfDelay = crlfDelay
    ? Math.max(kMincrlfDelay, crlfDelay)
    : kMincrlfDelay
  this.completer = completer

  this.setPrompt(prompt)

  this.terminal = !!terminal

  function onerror (err: unknown): void {
    self.emit('error', err)
  }

  function ondata (data: unknown): void {
    self[kNormalWrite](data)
  }

  function onend (): void {
    if (
      typeof self[kLine_buffer] === 'string' &&
        self[kLine_buffer].length > 0
    ) {
      self.emit('line', self[kLine_buffer])
    }
    self.close()
  }

  function ontermend (): void {
    if (typeof self.line === 'string' && self.line.length > 0) {
      self.emit('line', self.line)
    }
    self.close()
  }

  function onkeypress (s: string | undefined, key: Key | undefined): void {
    self[kTtyWrite](s, key)
    if (key?.sequence) {
      // If the key.sequence is half of a surrogate pair
      // (>= 0xd800 and <= 0xdfff), refresh the line so
      // the character is displayed appropriately.
      const ch = key.sequence.codePointAt(0) as number
      if (ch >= 0xd800 && ch <= 0xdfff) self[kRefreshLine]()
    }
  }

  function onresize (): void {
    self[kRefreshLine]()
  }

  this[kLineObjectStream] = undefined

  input.on('error', onerror)

  if (!this.terminal) {
    const onSelfCloseWithoutTerminal = (): void => {
      input.removeListener('data', ondata)
      input.removeListener('error', onerror)
      input.removeListener('end', onend)
    }

    input.on('data', ondata)
    input.on('end', onend)
    self.once('close', onSelfCloseWithoutTerminal)
    this[kDecoder] = new StringDecoder('utf8')
  } else {
    const onSelfCloseWithTerminal = (): void => {
      input.removeListener('keypress', onkeypress)
      input.removeListener('error', onerror)
      input.removeListener('end', ontermend)
      if (output !== null && output !== undefined) {
        output.removeListener('resize', onresize)
      }
    }

    emitKeypressEvents(input, this)

    // `input` usually refers to stdin
    input.on('keypress', onkeypress)
    input.on('end', ontermend)

    this[kSetRawMode](true)
    this.terminal = true

    // Cursor position on the line.
    this.cursor = 0

    if (output !== null && output !== undefined) { output.on('resize', onresize) }

    self.once('close', onSelfCloseWithTerminal)
  }

  if (signal) {
    const onAborted = (): void => { self.close() }
    if (signal.aborted) {
      globalThis.process.nextTick(onAborted)
    } else {
      const disposable = addAbortListener(signal, onAborted)
      self.once('close', disposable[Symbol.dispose])
    }
  }

  // Current line
  this[kSetLine]('')

  input.resume()
}

Object.setPrototypeOf(InterfaceConstructor.prototype, EventEmitter.prototype)
Object.setPrototypeOf(InterfaceConstructor, EventEmitter)

/** The members of the class below that the constructor calls. */
interface BaseMethods {
  setPrompt (prompt: string): void
  setupHistoryManager (options: any): void
  close (): void
  [kNormalWrite] (data: unknown): void
  [kTtyWrite] (s: string | undefined, key: Key | undefined): void
  [kRefreshLine] (): void
  [kSetRawMode] (mode: boolean): boolean
  [kSetLine] (line?: string): void
}

type BaseConstructor = new (...args: any[]) => InterfaceFields & EmitterMembers & BaseMethods

/** The class `internal/readline/interface` names `Interface`: every method under a symbol key, but `question`, which the function below adds. */
const BaseInterface = class InterfaceBase extends (InterfaceConstructor as unknown as BaseConstructor) {
  get columns (): number {
    if (this.output?.columns) return this.output.columns
    return Infinity
  }

  /**
   * Sets the prompt written to the output.
   * @param {string} prompt
   * @returns {void}
   */
  override setPrompt (prompt: string): void {
    this[kPrompt] = prompt
  }

  /**
   * Returns the current prompt used by `rl.prompt()`.
   * @returns {string}
   */
  getPrompt (): string {
    return this[kPrompt]
  }

  override setupHistoryManager (options: any): void {
    this.historyManager = new ReplHistory(this as unknown as ReplHistoryContext, options)

    if (options.onHistoryFileLoaded) {
      this.historyManager.initialize(options.onHistoryFileLoaded)
    }

    // orivon:locked-global -- the target is the interface being built, never a page global
    Object.defineProperty(this, 'history', {
      __proto__: null,
      configurable: true,
      enumerable: true,
      get () { return this.historyManager.history },
      set (newHistory: string[]) { this.historyManager.history = newHistory }
    } as PropertyDescriptor & ThisType<any>)

    // orivon:locked-global -- the target is the interface being built, never a page global
    Object.defineProperty(this, 'historyIndex', {
      __proto__: null,
      configurable: true,
      enumerable: true,
      get () { return this.historyManager.index },
      set (historyIndex: number) { this.historyManager.index = historyIndex }
    } as PropertyDescriptor & ThisType<any>)

    // orivon:locked-global -- the target is the interface being built, never a page global
    Object.defineProperty(this, 'historySize', {
      __proto__: null,
      configurable: true,
      enumerable: true,
      get () { return this.historyManager.size }
    } as PropertyDescriptor & ThisType<any>)

    // orivon:locked-global -- the target is the interface being built, never a page global
    Object.defineProperty(this, 'isFlushing', {
      __proto__: null,
      configurable: true,
      enumerable: true,
      get () { return this.historyManager.isFlushing }
    } as PropertyDescriptor & ThisType<any>)
  }

  override [kSetRawMode] (mode: boolean): boolean {
    const wasInRawMode = this.input.isRaw

    if (typeof this.input.setRawMode === 'function') {
      this.input.setRawMode(mode)
    }

    return wasInRawMode
  }

  /**
   * Writes the configured `prompt` to a new line in `output`.
   * @param {boolean} [preserveCursor]
   * @returns {void}
   */
  prompt (preserveCursor?: boolean): void {
    if (this.paused) this.resume()
    if (this.terminal && globalThis.process.env.TERM !== 'dumb') {
      if (!preserveCursor) this.cursor = 0
      this[kRefreshLine]()
    } else {
      this[kWriteToOutput](this[kPrompt])
    }
  }

  [kQuestion] (query: string, cb: (answer: string) => void): void {
    if (this.closed) {
      throw useAfterClose('readline')
    }
    if (this[kQuestionCallback]) {
      this.prompt()
    } else {
      this[kOldPrompt] = this[kPrompt]
      this.setPrompt(query)
      this[kQuestionCallback] = cb
      this.prompt()
    }
  }

  override [kSetLine] (line = ''): void {
    this.line = line
    this[kIsMultiline] = line.includes('\n')
  }

  [kOnLine] (line: string): void {
    if (this[kQuestionCallback]) {
      const cb = this[kQuestionCallback]
      this[kQuestionCallback] = null
      this.setPrompt(this[kOldPrompt])
      cb(line)
    } else {
      this.emit('line', line)
    }
  }

  [kBeforeEdit] (oldText: string, oldCursor: number): void {
    this[kPushToUndoStack](oldText, oldCursor)
  }

  [kQuestionCancel] (): void {
    if (this[kQuestionCallback]) {
      this[kQuestionCallback] = null
      this.setPrompt(this[kOldPrompt])
      this.clearLine()
    }
  }

  [kWriteToOutput] (stringToWrite: string): void {
    validateString(stringToWrite, 'stringToWrite')

    if (this.output !== null && this.output !== undefined) {
      this.output.write(stringToWrite)
    }
  }

  [kAddHistory] (): string {
    return this.historyManager.addHistory(this[kIsMultiline], this[kLastCommandErrored])
  }

  override [kRefreshLine] (): void {
    // line length
    const line = this[kPrompt] + this.line
    const dispPos = this[kGetDisplayPos](line)
    const lineCols = dispPos.cols
    const lineRows = dispPos.rows

    // cursor position
    const cursorPos = this.getCursorPos()

    // First move to the bottom of the current line, based on cursor pos
    const prevRows = this.prevRows || 0
    if (prevRows > 0) {
      moveCursor(this.output, 0, -prevRows)
    }

    // Cursor to left edge.
    cursorTo(this.output, 0)
    // erase data
    clearScreenDown(this.output)

    if (this[kIsMultiline]) {
      const lines = this.line.split('\n')
      // Write first line with normal prompt
      this[kWriteToOutput](this[kPrompt] + (lines[0] as string))

      // For continuation lines, add the "|" prefix
      for (let i = 1; i < lines.length; i++) {
        this[kWriteToOutput](`\n${kMultilinePrompt.description as string}` + (lines[i] as string))
      }
    } else {
      // Write the prompt and the current buffer content.
      this[kWriteToOutput](line)
    }

    // Force terminal to allocate a new line
    if (lineCols === 0) {
      this[kWriteToOutput](' ')
    }

    // Move cursor to original position.
    cursorTo(this.output, cursorPos.cols)

    const diff = lineRows - cursorPos.rows
    if (diff > 0) {
      moveCursor(this.output, 0, -diff)
    }

    this.prevRows = cursorPos.rows
  }

  /**
   * Closes the `readline.Interface` instance.
   * @returns {void}
   */
  override close (): void {
    if (this.closed) return
    this.pause()
    if (this.terminal) {
      this[kSetRawMode](false)
    }
    this.closed = true
    this.emit('close')
  }

  /**
   * Pauses the `input` stream.
   * @returns {void | Interface}
   */
  pause (): this | undefined {
    if (this.closed) {
      throw useAfterClose('readline')
    }
    if (this.paused) return
    this.input.pause()
    this.paused = true
    this.emit('pause')
    return this
  }

  /**
   * Resumes the `input` stream if paused.
   * @returns {void | Interface}
   */
  resume (): this | undefined {
    if (this.closed) {
      throw useAfterClose('readline')
    }
    if (!this.paused) return
    this.input.resume()
    this.paused = false
    this.emit('resume')
    return this
  }

  /**
   * Writes either `data` or a `key` sequence identified by
   * `key` to the `output`.
   * @param {string} d
   * @param {{
   *   ctrl?: boolean;
   *   meta?: boolean;
   *   shift?: boolean;
   *   name?: string;
   *   }} [key]
   * @returns {void}
   */
  write (d?: any, key?: Key): void {
    if (this.closed) {
      throw useAfterClose('readline')
    }
    if (this.paused) this.resume()
    if (this.terminal) {
      this[kTtyWrite](d, key)
    } else {
      this[kNormalWrite](d)
    }
  }

  override [kNormalWrite] (b: any): void {
    if (b === undefined) {
      return
    }
    let string: string = this[kDecoder].write(b)
    if (
      this[kSawReturnAt] &&
      dateNow() - this[kSawReturnAt] <= this.crlfDelay
    ) {
      if (string.codePointAt(0) === 10) string = string.slice(1)
      this[kSawReturnAt] = 0
    }

    // Run test() on the new string chunk, not on the entire line buffer.
    let newPartContainsEnding = lineEnding.exec(string)
    if (newPartContainsEnding !== null) {
      if (this[kLine_buffer]) {
        string = this[kLine_buffer] + string
        this[kLine_buffer] = null
        lineEnding.lastIndex = 0 // Start the search from the beginning of the string.
        newPartContainsEnding = lineEnding.exec(string)
      }
      this[kSawReturnAt] = string.endsWith('\r')
        ? dateNow()
        : 0

      const indexes = [0, (newPartContainsEnding as RegExpExecArray).index, lineEnding.lastIndex]
      let nextMatch
      while ((nextMatch = lineEnding.exec(string)) !== null) {
        indexes.push(nextMatch.index, lineEnding.lastIndex)
      }
      const lastIndex = indexes.length - 1
      // Either '' or (conceivably) the unfinished portion of the next line
      this[kLine_buffer] = string.slice(indexes[lastIndex])
      for (let i = 1; i < lastIndex; i += 2) {
        this[kOnLine](string.slice(indexes[i - 1], indexes[i]))
      }
    } else if (string) {
      // No newlines this time, save what we have for next time
      if (this[kLine_buffer]) {
        this[kLine_buffer] += string
      } else {
        this[kLine_buffer] = string
      }
    }
  }

  [kInsertString] (c: string): void {
    this[kBeforeEdit](this.line, this.cursor)
    if (!this.isCompletionEnabled) {
      this.line += c
      this.cursor += c.length
      this[kWriteToOutput](c)
      return
    }
    if (this.cursor < this.line.length) {
      const beg = this.line.slice(0, this.cursor)
      const end = this.line.slice(this.cursor, this.line.length)
      this[kSetLine](beg + c + end)
      this.cursor += c.length
      this[kRefreshLine]()
    } else {
      const oldPos = this.getCursorPos()
      this.line += c
      this.cursor += c.length
      const newPos = this.getCursorPos()

      if (oldPos.rows < newPos.rows) {
        this[kRefreshLine]()
      } else {
        this[kWriteToOutput](c)
      }
    }
  }

  async [kTabComplete] (lastKeypressWasTab: boolean): Promise<void> {
    this.pause()
    const string = this.line.slice(0, this.cursor)
    let value
    try {
      value = await (this.completer as (line: string) => unknown).call(this, string)
    } catch (err) {
      this[kWriteToOutput](`Tab completion error: ${inspect(err)}`)
      return
    } finally {
      this.resume()
    }
    this[kTabCompleter](lastKeypressWasTab, value as [string[], string])
  }

  [kTabCompleter] (lastKeypressWasTab: boolean, { 0: completions, 1: completeOn }: [string[], string]): void {
    // Result and the text that was completed.

    if (!completions || completions.length === 0) {
      return
    }

    // If there is a common prefix to all matches, then apply that portion.
    const prefix = commonPrefix(
      Array.prototype.filter.call(completions, (e: string) => e !== '')
    )
    if (prefix.startsWith(completeOn) &&
        prefix.length > completeOn.length) {
      this[kInsertString](prefix.slice(completeOn.length))
      return
    } else if (!completeOn.startsWith(prefix)) {
      this[kSetLine](this.line.slice(0, this.cursor - completeOn.length) +
                  prefix +
                  this.line.slice(this.cursor, this.line.length))
      this.cursor = this.cursor - completeOn.length + prefix.length
      this[kRefreshLine]()
      return
    }

    if (!lastKeypressWasTab) {
      return
    }

    this[kBeforeEdit](this.line, this.cursor)

    // Apply/show completions.
    const completionsWidth: number[] = Array.prototype.map.call(completions, (e: string) =>
      getStringWidth(e)
    ) as number[]
    const width = Math.max.apply(undefined, completionsWidth) + 2 // 2 space padding
    let maxColumns = Math.floor(this.columns / width) || 1
    if (maxColumns === Infinity) {
      maxColumns = 1
    }
    let output = '\r\n'
    let lineIndex = 0
    let whitespace = 0
    for (let i = 0; i < completions.length; i++) {
      const completion = completions[i] as string
      if (completion === '' || lineIndex === maxColumns) {
        output += '\r\n'
        lineIndex = 0
        whitespace = 0
      } else {
        output += ' '.repeat(whitespace)
      }
      if (completion !== '') {
        output += completion
        whitespace = width - (completionsWidth[i] as number)
        lineIndex++
      } else {
        output += '\r\n'
      }
    }
    if (lineIndex !== 0) {
      output += '\r\n\r\n'
    }
    this[kWriteToOutput](output)
    this[kRefreshLine]()
  }

  [kWordLeft] (): void {
    if (this.cursor > 0) {
      // Reverse the string and match a word near beginning
      // to avoid quadratic time complexity
      const leading = this.line.slice(0, this.cursor)
      const reversed = Array.from(leading).reverse().join('')
      const match = /^\s*(?:[^\w\s]+|\w+)?/.exec(reversed) as RegExpExecArray
      this[kMoveCursor](-match[0].length)
    }
  }

  [kWordRight] (): void {
    if (this.cursor < this.line.length) {
      const trailing = this.line.slice(this.cursor)
      const match = /^(?:\s+|[^\w\s]+|\w+)\s*/.exec(trailing) as RegExpExecArray
      this[kMoveCursor](match[0].length)
    }
  }

  [kDeleteLeft] (): void {
    if (this.cursor > 0 && this.line.length > 0) {
      this[kBeforeEdit](this.line, this.cursor)
      // The number of UTF-16 units comprising the character to the left
      const charSize = charLengthLeft(this.line, this.cursor)
      this.line =
        this.line.slice(0, this.cursor - charSize) +
        this.line.slice(this.cursor, this.line.length)

      this.cursor -= charSize
      this[kRefreshLine]()
    }
  }

  [kDeleteRight] (): void {
    if (this.cursor < this.line.length) {
      this[kBeforeEdit](this.line, this.cursor)
      // The number of UTF-16 units comprising the character to the left
      const charSize = charLengthAt(this.line, this.cursor)
      this.line =
        this.line.slice(0, this.cursor) +
        this.line.slice(this.cursor + charSize, this.line.length)
      this[kRefreshLine]()
    }
  }

  [kDeleteWordLeft] (): void {
    if (this.cursor > 0) {
      this[kBeforeEdit](this.line, this.cursor)
      // Reverse the string and match a word near beginning
      // to avoid quadratic time complexity
      let leading = this.line.slice(0, this.cursor)
      const reversed = Array.from(leading).reverse().join('')
      const match = /^\s*(?:[^\w\s]+|\w+)?/.exec(reversed) as RegExpExecArray
      leading = leading.slice(0, leading.length - match[0].length)
      this.line = leading + this.line.slice(this.cursor, this.line.length)
      this.cursor = leading.length
      this[kRefreshLine]()
    }
  }

  [kDeleteWordRight] (): void {
    if (this.cursor < this.line.length) {
      this[kBeforeEdit](this.line, this.cursor)
      const trailing = this.line.slice(this.cursor)
      const match = /^(?:\s+|\W+|\w+)\s*/.exec(trailing) as RegExpExecArray
      this.line = this.line.slice(0, this.cursor) + trailing.slice(match[0].length)
      this[kRefreshLine]()
    }
  }

  [kDeleteLineLeft] (): void {
    this[kBeforeEdit](this.line, this.cursor)
    const del = this.line.slice(0, this.cursor)
    this[kSetLine](this.line.slice(this.cursor))
    this.cursor = 0
    this[kPushToKillRing](del)
    this[kRefreshLine]()
  }

  [kDeleteLineRight] (): void {
    this[kBeforeEdit](this.line, this.cursor)
    const del = this.line.slice(this.cursor)
    this[kSetLine](this.line.slice(0, this.cursor))
    this[kPushToKillRing](del)
    this[kRefreshLine]()
  }

  [kPushToKillRing] (del: string): void {
    if (!del || del === this[kKillRing][0]) return
    this[kKillRing].unshift(del)
    this[kKillRingCursor] = 0
    while (this[kKillRing].length > kMaxLengthOfKillRing) { this[kKillRing].pop() }
  }

  [kYank] (): void {
    if (this[kKillRing].length > 0) {
      this[kYanking] = true
      this[kInsertString](this[kKillRing][this[kKillRingCursor]] as string)
    }
  }

  [kYankPop] (): void {
    if (!this[kYanking]) {
      return
    }
    if (this[kKillRing].length > 1) {
      const lastYank = this[kKillRing][this[kKillRingCursor]] as string
      this[kKillRingCursor]++
      if (this[kKillRingCursor] >= this[kKillRing].length) {
        this[kKillRingCursor] = 0
      }
      const currentYank = this[kKillRing][this[kKillRingCursor]] as string
      const head = this.line.slice(0, this.cursor - lastYank.length)
      const tail = this.line.slice(this.cursor)
      this[kSetLine](head + currentYank + tail)
      this.cursor = head.length + currentYank.length
      this[kRefreshLine]()
    }
  }

  [kSavePreviousState] (): void {
    this[kPreviousLine] = this.line
    this[kPreviousCursor] = this.cursor
    this[kPreviousPrevRows] = this.prevRows
  }

  [kRestorePreviousState] (): void {
    this[kSetLine](this[kPreviousLine])
    this.cursor = this[kPreviousCursor]
    this.prevRows = this[kPreviousPrevRows]
  }

  clearLine (): void {
    this[kMoveCursor](+Infinity)
    this[kWriteToOutput]('\r\n')
    this[kSetLine]('')
    this.cursor = 0
    this.prevRows = 0
  }

  [kLine] (): void {
    this[kSavePreviousState]()
    const line = this[kAddHistory]()
    this[kUndoStack] = []
    this[kRedoStack] = []
    this.clearLine()
    this[kOnLine](line)
  }

  // TODO(puskin94): edit [kTtyWrite] to make call this function on a new key combination
  //                 to make it add a new line in the middle of a "complete" multiline.
  //                 I tried with shift + enter but it is not detected. Find a new one.
  //                 Make sure to call this[kSavePreviousState](); && this.clearLine();
  //                 before calling this[kAddNewLineOnTTY] to simulate what [kLine] is doing.

  // When this function is called, the actual cursor is at the very end of the whole string,
  // No matter where the new line was entered.
  // This function should only be used when the output is a TTY
  [kAddNewLineOnTTY] (): void {
    // Restore terminal state and store current line
    this[kRestorePreviousState]()
    const originalLine = this.line

    // Split the line at the current cursor position
    const beforeCursor = this.line.slice(0, this.cursor)
    let afterCursor = this.line.slice(this.cursor, this.line.length)

    // Add the new line where the cursor is at
    this[kSetLine](`${beforeCursor}\n${afterCursor}`)

    // To account for the new line
    this.cursor += 1

    const hasContentAfterCursor = afterCursor.length > 0
    const cursorIsNotOnFirstLine = (this.prevRows as number) > 0
    let needsRewriteFirstLine = false

    // Handle cursor positioning based on different scenarios
    if (hasContentAfterCursor) {
      const splitBeg = beforeCursor.split('\n')
      // Determine if we need to rewrite the first line
      needsRewriteFirstLine = splitBeg.length < 2

      // If the cursor is not on the first line
      if (cursorIsNotOnFirstLine) {
        const splitEnd = afterCursor.split('\n')

        // If the cursor when I pressed enter was at least on the second line
        // I need to completely erase the line where the cursor was pressed because it is possible
        // That it was pressed in the middle of the line, hence I need to write the whole line.
        // To achieve that, I need to reach the line above the current line coming from the end
        const dy = splitEnd.length + 1

        // Calculate how many Xs we need to move on the right to get to the end of the line
        const dxEndOfLineAbove = (splitBeg[splitBeg.length - 2] || '').length + (kMultilinePrompt.description as string).length
        moveCursor(this.output, dxEndOfLineAbove, -dy)

        // This is the line that was split in the middle
        // Just add it to the rest of the line that will be printed later
        afterCursor = `${splitBeg[splitBeg.length - 1] as string}\n${afterCursor}`
      } else {
        // Otherwise, go to the very beginning of the first line and erase everything
        const dy = originalLine.split('\n').length
        moveCursor(this.output, 0, -dy)
      }

      // Erase from the cursor to the end of the line
      clearScreenDown(this.output)

      if (cursorIsNotOnFirstLine) {
        this[kWriteToOutput]('\n')
      }
    }

    if (needsRewriteFirstLine) {
      this[kWriteToOutput](`${this[kPrompt]}${beforeCursor}\n${kMultilinePrompt.description as string}`)
    } else {
      this[kWriteToOutput](kMultilinePrompt.description as string)
    }

    // Write the rest and restore the cursor to where the user left it
    if (hasContentAfterCursor) {
      // Save the cursor pos, we need to come back here
      const oldCursor = this.getCursorPos()

      // Write everything after the cursor which has been deleted by clearScreenDown
      const formattedEndContent = afterCursor.replaceAll('\n', `\n${kMultilinePrompt.description as string}`)

      this[kWriteToOutput](formattedEndContent)

      const newCursor = this[kGetDisplayPos](this.line)

      // Go back to where the cursor was, with relative movement
      moveCursor(this.output, oldCursor.cols - newCursor.cols, oldCursor.rows - newCursor.rows)

      // Setting how many rows we have on top of the cursor
      // Necessary for kRefreshLine
      this.prevRows = oldCursor.rows
    } else {
      // Setting how many rows we have on top of the cursor
      // Necessary for kRefreshLine
      this.prevRows = this.line.split('\n').length - 1
    }
  }

  [kPushToUndoStack] (text: string, cursor: number): void {
    if (this[kUndoStack].push({ text, cursor }) > kMaxUndoRedoStackSize) {
      this[kUndoStack].shift()
    }
  }

  [kUndo] (): void {
    if (this[kUndoStack].length <= 0) return

    this[kRedoStack].push({ text: this.line, cursor: this.cursor })

    const entry = this[kUndoStack].pop() as { text: string, cursor: number }
    this[kSetLine](entry.text)
    this.cursor = entry.cursor

    this[kRefreshLine]()
  }

  [kRedo] (): void {
    if (this[kRedoStack].length <= 0) return

    this[kUndoStack].push({ text: this.line, cursor: this.cursor })

    const entry = this[kRedoStack].pop() as { text: string, cursor: number }
    this[kSetLine](entry.text)
    this.cursor = entry.cursor

    this[kRefreshLine]()
  }

  [kMultilineMove] (direction: number, splitLines: string[], { rows, cols }: { rows: number, cols: number }): void {
    const curr = splitLines[rows] as string
    const down = direction === 1
    const adj = splitLines[rows + direction] as string
    const promptLen = (kMultilinePrompt.description as string).length
    let amountToMove
    // Clamp distance to end of current + prompt + next/prev line + newline
    const clamp = down
      ? curr.length - cols + promptLen + adj.length + 1
      : -cols + 1
    const shouldClamp = cols > adj.length + 1

    if (shouldClamp) {
      if (this[kPreviousCursorCols] === -1) {
        this[kPreviousCursorCols] = cols
      }
      amountToMove = clamp
    } else {
      if (down) {
        amountToMove = curr.length + 1
      } else {
        amountToMove = -adj.length - 1
      }
      if (this[kPreviousCursorCols] !== -1) {
        if (this[kPreviousCursorCols] <= adj.length) {
          amountToMove += this[kPreviousCursorCols] - cols
          this[kPreviousCursorCols] = -1
        } else {
          amountToMove = clamp
        }
      }
    }

    this[kMoveCursor](amountToMove)
  }

  [kMoveDownOrHistoryNext] (): void {
    const cursorPos = this.getCursorPos()
    const splitLines = this.line.split('\n')
    if (this[kIsMultiline] && cursorPos.rows < splitLines.length - 1) {
      this[kMultilineMove](1, splitLines, cursorPos)
      return
    }
    this[kPreviousCursorCols] = -1
    this[kHistoryNext]()
  }

  // TODO(BridgeAR): Add underscores to the search part and a red background in
  // case no match is found. This should only be the visual part and not the
  // actual line content!
  // TODO(BridgeAR): In case the substring based search is active and the end is
  // reached, show a comment how to search the history as before. E.g., using
  // <ctrl> + N. Only show this after two/three UPs or DOWNs, not on the first
  // one.
  [kHistoryNext] (): void {
    if (!this.historyManager.canNavigateToNext()) { return }

    this[kBeforeEdit](this.line, this.cursor)
    this[kSetLine](this.historyManager.navigateToNext(this[kSubstringSearch]))
    this.cursor = this.line.length // Set cursor to end of line.
    this[kRefreshLine]()
  }

  [kMoveUpOrHistoryPrev] (): void {
    const cursorPos = this.getCursorPos()
    if (this[kIsMultiline] && cursorPos.rows > 0) {
      const splitLines = this.line.split('\n')
      this[kMultilineMove](-1, splitLines, cursorPos)
      return
    }
    this[kPreviousCursorCols] = -1
    this[kHistoryPrev]()
  }

  [kHistoryPrev] (): void {
    if (!this.historyManager.canNavigateToPrevious()) { return }

    this[kBeforeEdit](this.line, this.cursor)
    this[kSetLine](this.historyManager.navigateToPrevious(this[kSubstringSearch]))
    this.cursor = this.line.length // Set cursor to end of line.
    this[kRefreshLine]()
  }

  // Returns the last character's display position of the given string
  [kGetDisplayPos] (str: string): { cols: number, rows: number } {
    let offset = 0
    const col = this.columns
    let rows = 0
    str = stripVTControlCharacters(str)

    for (const char of str) {
      if (char === '\n') {
        // Rows must be incremented by 1 even if offset = 0 or col = +Infinity.
        rows += Math.ceil(offset / col) || 1
        // Only add prefix offset for continuation lines in user input (not prompts)
        offset = this[kIsMultiline] ? (kMultilinePrompt.description as string).length : 0
        continue
      }
      // Tabs must be aligned by an offset of the tab size.
      if (char === '\t') {
        offset += this.tabSize - (offset % this.tabSize)
        continue
      }
      const width = getStringWidth(char, false /* stripVTControlCharacters */)
      if (width === 0 || width === 1) {
        offset += width
      } else {
        // width === 2
        if ((offset + 1) % col === 0) {
          offset++
        }
        offset += 2
      }
    }

    const cols = offset % col
    rows += (offset - cols) / col

    return { cols, rows }
  }

  /**
   * Returns the real position of the cursor in relation
   * to the input prompt + string.
   * @returns {{
   *   rows: number;
   *   cols: number;
   *   }}
   */
  getCursorPos (): { cols: number, rows: number } {
    const strBeforeCursor = this[kPrompt] + this.line.slice(0, this.cursor)

    return this[kGetDisplayPos](strBeforeCursor)
  }

  // This function moves cursor dx places to the right
  // (-dx for left) and refreshes the line if it is needed.
  [kMoveCursor] (dx: number): void {
    if (dx === 0) {
      return
    }
    const oldPos = this.getCursorPos()
    this.cursor += dx

    // Bounds check
    if (this.cursor < 0) {
      this.cursor = 0
    } else if (this.cursor > this.line.length) {
      this.cursor = this.line.length
    }

    const newPos = this.getCursorPos()

    // Check if cursor stayed on the line.
    if (oldPos.rows === newPos.rows) {
      const diffWidth = newPos.cols - oldPos.cols
      moveCursor(this.output, diffWidth, 0)
    } else {
      this[kRefreshLine]()
    }
  }

  // Handle a write from the tty
  override [kTtyWrite] (s: any, key?: Key): void {
    const previousKey = this[kPreviousKey]
    key ||= kEmptyObject
    this[kPreviousKey] = key
    let shouldResetPreviousCursorCols = true

    if (!key.meta || key.name !== 'y') {
      // Reset yanking state unless we are doing yank pop.
      this[kYanking] = false
    }

    // Activate or deactivate substring search.
    if (
      (key.name === 'up' || key.name === 'down') &&
      !key.ctrl &&
      !key.meta &&
      !key.shift
    ) {
      if (this[kSubstringSearch] === null && !this[kIsMultiline]) {
        this[kSubstringSearch] = this.line.slice(0, this.cursor)
      }
    } else if (this[kSubstringSearch] !== null) {
      this[kSubstringSearch] = null
      // Reset the index in case there's no match.
      if (this.history.length === this.historyIndex) {
        this.historyIndex = -1
      }
    }

    // Undo & Redo
    if (typeof key.sequence === 'string') {
      switch ((key.sequence as string).codePointAt(0)) {
        case 0x1f:
          this[kUndo]()
          return
        case 0x1e:
          this[kRedo]()
          return
        default:
          break
      }
    }

    // Ignore escape key, fixes
    // https://github.com/nodejs/node-v0.x-archive/issues/2876.
    if (key.name === 'escape') return

    if (key.ctrl && key.shift) {
      /* Control and shift pressed */
      switch (key.name) {
        // TODO(BridgeAR): The transmitted escape sequence is `\b` and that is
        // identical to <ctrl>-h. It should have a unique escape sequence.
        case 'backspace':
          this[kDeleteLineLeft]()
          break

        case 'delete':
          this[kDeleteLineRight]()
          break
      }
    } else if (key.ctrl) {
      /* Control key pressed */

      switch (key.name) {
        case 'c':
          if (this.listenerCount('SIGINT') > 0) {
            this.emit('SIGINT')
          } else {
            // This readline instance is finished
            this.close()
            this[kQuestionReject]?.(new AbortError('Aborted with Ctrl+C'))
          }
          break

        case 'h': // delete left
          this[kDeleteLeft]()
          break

        case 'd': // delete right or EOF
          if (this.cursor === 0 && this.line.length === 0) {
            // This readline instance is finished
            this.close()
            this[kQuestionReject]?.(new AbortError('Aborted with Ctrl+D'))
          } else if (this.cursor < this.line.length) {
            this[kDeleteRight]()
          }
          break

        case 'u': // Delete from current to start of line
          this[kDeleteLineLeft]()
          break

        case 'k': // Delete from current to end of line
          this[kDeleteLineRight]()
          break

        case 'a': // Go to the start of the line
          this[kMoveCursor](-Infinity)
          break

        case 'e': // Go to the end of the line
          this[kMoveCursor](+Infinity)
          break

        case 'b': // back one character
          this[kMoveCursor](-charLengthLeft(this.line, this.cursor))
          break

        case 'f': // Forward one character
          this[kMoveCursor](+charLengthAt(this.line, this.cursor))
          break

        case 'l': // Clear the whole screen
          cursorTo(this.output, 0, 0)
          clearScreenDown(this.output)
          this[kRefreshLine]()
          break

        case 'n': // next history item
          this[kHistoryNext]()
          break

        case 'p': // Previous history item
          this[kHistoryPrev]()
          break

        case 'y': // Yank killed string
          this[kYank]()
          break

        case 'z':
          if (globalThis.process.platform === 'win32') break
          if (this.listenerCount('SIGTSTP') > 0) {
            this.emit('SIGTSTP')
          } else {
            globalThis.process.once('SIGCONT', () => {
              // Don't raise events if stream has already been abandoned.
              if (!this.paused) {
                // Stream must be paused and resumed after SIGCONT to catch
                // SIGINT, SIGTSTP, and EOF.
                this.pause()
                this.emit('SIGCONT')
              }
              // Explicitly re-enable "raw mode" and move the cursor to
              // the correct position.
              // See https://github.com/joyent/node/issues/3295.
              this[kSetRawMode](true)
              this[kRefreshLine]()
            })
            this[kSetRawMode](false)
            globalThis.process.kill(globalThis.process.pid, 'SIGTSTP')
          }
          break

        case 'w': // Delete backwards to a word boundary
        // TODO(BridgeAR): The transmitted escape sequence is `\b` and that is
        // identical to <ctrl>-h. It should have a unique escape sequence.
        // Falls through
        case 'backspace':
          this[kDeleteWordLeft]()
          break

        case 'delete': // Delete forward to a word boundary
          this[kDeleteWordRight]()
          break

        case 'left':
          this[kWordLeft]()
          break

        case 'right':
          this[kWordRight]()
          break
      }
    } else if (key.meta) {
      /* Meta key pressed */

      switch (key.name) {
        case 'b': // backward word
          this[kWordLeft]()
          break

        case 'f': // forward word
          this[kWordRight]()
          break

        case 'd': // delete forward word
        case 'delete':
          this[kDeleteWordRight]()
          break

        case 'backspace': // Delete backwards to a word boundary
          this[kDeleteWordLeft]()
          break

        case 'y': // Doing yank pop
          this[kYankPop]()
          break
      }
    } else {
      /* No modifier keys used */

      // \r bookkeeping is only relevant if a \n comes right after.
      if (this[kSawReturnAt] && key.name !== 'enter') this[kSawReturnAt] = 0

      switch (key.name) {
        case 'return': // Carriage return, i.e. \r
          this[kSawReturnAt] = dateNow()
          this[kLine]()
          break

        case 'enter':
          // When key interval > crlfDelay
          if (
            this[kSawReturnAt] === 0 ||
            dateNow() - this[kSawReturnAt] > this.crlfDelay
          ) {
            this[kLine]()
          }
          this[kSawReturnAt] = 0
          break

        case 'backspace':
          this[kDeleteLeft]()
          break

        case 'delete':
          this[kDeleteRight]()
          break

        case 'left':
          // Obtain the code point to the left
          this[kMoveCursor](-charLengthLeft(this.line, this.cursor))
          break

        case 'right':
          this[kMoveCursor](+charLengthAt(this.line, this.cursor))
          break

        case 'home':
          this[kMoveCursor](-Infinity)
          break

        case 'end':
          this[kMoveCursor](+Infinity)
          break

        case 'up':
          shouldResetPreviousCursorCols = false
          this[kMoveUpOrHistoryPrev]()
          break

        case 'down':
          shouldResetPreviousCursorCols = false
          this[kMoveDownOrHistoryNext]()
          break

        case 'tab':
          // If tab completion enabled, do that...
          if (
            typeof this.completer === 'function' &&
            this.isCompletionEnabled
          ) {
            const lastKeypressWasTab =
              previousKey && previousKey.name === 'tab'
            this[kTabComplete](lastKeypressWasTab as boolean)
            break
          }
          // ...else the key is typed as any other.
          insertTyped(this, s)
          break
        default:
          insertTyped(this, s)
      }
    }
    if (shouldResetPreviousCursorCols) {
      this[kPreviousCursorCols] = -1
    }
  }

  /**
   * Creates an `AsyncIterator` object that iterates through
   * each line in the input stream as a string.
   * @returns {AsyncIterableIterator<string>}
   */
  [Symbol.asyncIterator] (): AsyncIterableIterator<string> {
    if (this[kLineObjectStream] === undefined) {
      this[kLineObjectStream] = (EventEmitter as unknown as { on: (emitter: unknown, event: string, options: object) => AsyncIterableIterator<string> }).on(
        this, 'line', {
          close: ['close'],
          highWaterMark: 1024,
          [kFirstEventParam]: true
        })
    }
    return this[kLineObjectStream]
  }
}
// Both constructors are named `Interface`, whatever a bundler calls the two bindings in one file.
Object.defineProperty(BaseInterface, 'name', { __proto__: null, value: 'Interface', configurable: true } as PropertyDescriptor)

// The one enumerable member of the class, as Node assigns it, named as Node names it.
const disposeInterface = function (this: { close: () => void }): void {
  this.close()
}
Object.defineProperty(disposeInterface, 'name', { __proto__: null, value: '[Symbol.dispose]', configurable: true } as PropertyDescriptor)
;(BaseInterface.prototype as any)[Symbol.dispose] = disposeInterface

/** Node's `util.promisify.custom`: the registry symbol a function carries its promise form under. */
const kCustomPromisified = Symbol.for('nodejs.util.promisify.custom')

function Interface (this: any, input?: any, output?: any, completer?: any, terminal?: any): any {
  if (!(this instanceof Interface)) {
    return new (Interface as any)(input, output, completer, terminal)
  }

  if (input?.input &&
      typeof input.completer === 'function' && input.completer.length !== 2) {
    const { completer } = input
    input.completer = (v: string, cb: (error: unknown, result: unknown) => void) => { cb(null, completer(v)) }
  } else if (typeof completer === 'function' && completer.length !== 2) {
    const realCompleter = completer
    completer = (v: string, cb: (error: unknown, result: unknown) => void) => { cb(null, realCompleter(v)) }
  }

  Reflect.apply(InterfaceConstructor, this, [input, output, completer, terminal])

  if (globalThis.process.env.TERM === 'dumb') {
    ;(this as any)._ttyWrite = _ttyWriteDumb.bind(this)
  }
}

Object.defineProperty(Interface, 'name', { __proto__: null, value: 'Interface', configurable: true } as PropertyDescriptor)
Object.setPrototypeOf(Interface.prototype, BaseInterface.prototype)
Object.setPrototypeOf(Interface, BaseInterface)

/**
 * Displays `query` by writing it to the `output`.
 * @param {string} query
 * @param {{ signal?: AbortSignal; }} [options]
 * @param {Function} cb
 * @returns {void}
 */
Interface.prototype.question = function question (this: any, query: string, options?: any, cb?: (answer: string) => void): void {
  cb = typeof options === 'function' ? options : cb
  if (options === null || typeof options !== 'object') {
    options = kEmptyObject
  }

  if (options.signal) {
    validateAbortSignal(options.signal, 'options.signal')
    if (options.signal.aborted) {
      return
    }

    const onAbort = (): void => {
      this[kQuestionCancel]()
    }
    const disposable = addAbortListener(options.signal, onAbort)
    const originalCb = cb
    cb = typeof cb === 'function'
      ? (answer: string) => {
          disposable[Symbol.dispose]()
          originalCb?.(answer)
        }
      : disposable[Symbol.dispose] as unknown as (answer: string) => void
  }

  if (typeof cb === 'function') {
    this[kQuestion](query, cb)
  }
}
Interface.prototype.question[kCustomPromisified] = function question (this: any, query: string, options?: any): Promise<string> {
  if (options === null || typeof options !== 'object') {
    options = kEmptyObject
  }

  if (options.signal?.aborted) {
    return Promise.reject(
      new AbortError(undefined, { cause: options.signal.reason }))
  }

  return new Promise((resolve, reject) => {
    let cb: (answer: string) => void = resolve

    if (options.signal) {
      const onAbort = (): void => {
        reject(new AbortError(undefined, { cause: options.signal.reason }))
      }
      const disposable = addAbortListener(options.signal, onAbort)
      cb = (answer: string) => {
        disposable[Symbol.dispose]()
        resolve(answer)
      }
    }

    this.question(query, options, cb)
  })
}

/**
 * Creates a new `readline.Interface` instance.
 * @param {Readable | {
 *   input: Readable;
 *   output: Writable;
 *   completer?: Function;
 *   terminal?: boolean;
 *   history?: string[];
 *   historySize?: number;
 *   removeHistoryDuplicates?: boolean;
 *   prompt?: string;
 *   crlfDelay?: number;
 *   escapeCodeTimeout?: number;
 *   tabSize?: number;
 *   signal?: AbortSignal;
 *   }} input
 * @param {Writable} [output]
 * @param {Function} [completer]
 * @param {boolean} [terminal]
 * @returns {Interface}
 */
function createInterface (input: any, output?: any, completer?: any, terminal?: any): any {
  return new (Interface as any)(input, output, completer, terminal)
}

/** The legacy names of the symbol-keyed members: what a subclass written for the old interface overrides and calls. */
const legacyMethods: ReadonlyArray<readonly [symbol, string]> = [
  [kSetRawMode, '_setRawMode'], [kOnLine, '_onLine'], [kWriteToOutput, '_writeToOutput'], [kAddHistory, '_addHistory'],
  [kRefreshLine, '_refreshLine'], [kNormalWrite, '_normalWrite'], [kInsertString, '_insertString'],
  [kTabComplete, '_tabComplete'], [kWordLeft, '_wordLeft'], [kWordRight, '_wordRight'], [kDeleteLeft, '_deleteLeft'],
  [kDeleteRight, '_deleteRight'], [kDeleteWordLeft, '_deleteWordLeft'], [kDeleteWordRight, '_deleteWordRight'],
  [kDeleteLineLeft, '_deleteLineLeft'], [kDeleteLineRight, '_deleteLineRight'], [kLine, '_line'],
  [kHistoryNext, '_historyNext'], [kHistoryPrev, '_historyPrev'], [kGetDisplayPos, '_getDisplayPos'],
  [kMoveCursor, '_moveCursor'], [kTtyWrite, '_ttyWrite']
]

/** The legacy names of the symbol-keyed fields, each a getter and a setter. */
const legacyFields: ReadonlyArray<readonly [string, symbol]> = [
  ['_decoder', kDecoder], ['_line_buffer', kLine_buffer], ['_oldPrompt', kOldPrompt], ['_previousKey', kPreviousKey],
  ['_prompt', kPrompt], ['_questionCallback', kQuestionCallback], ['_sawKeyPress', kSawKeyPress],
  ['_sawReturnAt', kSawReturnAt]
]

const redirects: PropertyDescriptorMap = {}
// Defining proxies for the internal instance properties for backward compatibility.
for (const [name, key] of legacyFields) {
  redirects[name] = {
    __proto__: null,
    get (this: any) { return this[key] },
    set (this: any, value: unknown) { this[key] = value }
  } as PropertyDescriptor
}
// Redirect internal prototype methods to the underscore notation for backward compatibility.
for (const [key, name] of legacyMethods) {
  redirects[key as unknown as string] = {
    __proto__: null,
    get (this: any) { return this[name] }
  } as PropertyDescriptor
}
// orivon:locked-global -- the target is the interface's own prototype, never a page global
Object.defineProperties(Interface.prototype, redirects)

// Make internal methods public for backward compatibility.
Interface.prototype._setRawMode = BaseInterface.prototype[kSetRawMode]
Interface.prototype._onLine = BaseInterface.prototype[kOnLine]
Interface.prototype._writeToOutput = BaseInterface.prototype[kWriteToOutput]
Interface.prototype._addHistory = BaseInterface.prototype[kAddHistory]
Interface.prototype._refreshLine = BaseInterface.prototype[kRefreshLine]
Interface.prototype._normalWrite = BaseInterface.prototype[kNormalWrite]
Interface.prototype._insertString = BaseInterface.prototype[kInsertString]
Interface.prototype._tabComplete = function (this: any, lastKeypressWasTab: boolean): void {
  // Overriding parent method because `this.completer` in the legacy
  // implementation takes a callback instead of being an async function.
  this.pause()
  const string = this.line.slice(0, this.cursor)
  this.completer(string, (err: unknown, value: [string[], string]) => {
    this.resume()

    if (err) {
      this._writeToOutput(`Tab completion error: ${inspect(err)}`)
      return
    }

    this[kTabCompleter](lastKeypressWasTab, value)
  })
}
Interface.prototype._wordLeft = BaseInterface.prototype[kWordLeft]
Interface.prototype._wordRight = BaseInterface.prototype[kWordRight]
Interface.prototype._deleteLeft = BaseInterface.prototype[kDeleteLeft]
Interface.prototype._deleteRight = BaseInterface.prototype[kDeleteRight]
Interface.prototype._deleteWordLeft = BaseInterface.prototype[kDeleteWordLeft]
Interface.prototype._deleteWordRight = BaseInterface.prototype[kDeleteWordRight]
Interface.prototype._deleteLineLeft = BaseInterface.prototype[kDeleteLineLeft]
Interface.prototype._deleteLineRight = BaseInterface.prototype[kDeleteLineRight]
Interface.prototype._line = BaseInterface.prototype[kLine]
Interface.prototype._historyNext = BaseInterface.prototype[kHistoryNext]
Interface.prototype._historyPrev = BaseInterface.prototype[kHistoryPrev]
Interface.prototype._getDisplayPos = BaseInterface.prototype[kGetDisplayPos]
Interface.prototype._getCursorPos = BaseInterface.prototype.getCursorPos
Interface.prototype._moveCursor = BaseInterface.prototype[kMoveCursor]
Interface.prototype._ttyWrite = BaseInterface.prototype[kTtyWrite]

function _ttyWriteDumb (this: any, s: unknown, key?: Key): void {
  key ||= kEmptyObject
  if (key.name === 'escape') return

  if (this[kSawReturnAt] && key.name !== 'enter') { this[kSawReturnAt] = 0 }

  if (key.ctrl) {
    if (key.name === 'c') {
      if (this.listenerCount('SIGINT') > 0) {
        this.emit('SIGINT')
      } else {
        // This readline instance is finished
        this.close()
      }

      return
    } else if (key.name === 'd') {
      this.close()
      return
    }
  }

  switch (key.name) {
    case 'return': // Carriage return, i.e. \r
      this[kSawReturnAt] = dateNow()
      this._line()
      break

    case 'enter':
      // When key interval > crlfDelay
      if (this[kSawReturnAt] === 0 ||
          dateNow() - this[kSawReturnAt] > this.crlfDelay) {
        this._line()
      }
      this[kSawReturnAt] = 0
      break

    default:
      if (typeof s === 'string' && s) {
        this.line += s
        this.cursor += s.length
        this._writeToOutput(s)
      }
  }
}

/** The shapes of the two exports, which TypeScript cannot read off functions that are also constructors. */
export type ReadlineInterface = InstanceType<typeof BaseInterface> & Record<string, any>

export interface InterfaceStatic {
  new (input: InterfaceOptions | any, output?: any, completer?: any, terminal?: any): ReadlineInterface
  (input: InterfaceOptions | any, output?: any, completer?: any, terminal?: any): ReadlineInterface
  readonly prototype: ReadlineInterface
}

const InterfaceExport = Interface as unknown as InterfaceStatic

export { BaseInterface, InterfaceConstructor, InterfaceExport as Interface, createInterface }
