// The history manager of `readline.Interface` (and of the REPL built on it): the list of lines, the position in it,
// navigation to the previous and next line that starts with what was typed, and, only when the caller asks for a file
// (`onHistoryFileLoaded`, as the REPL does), a history file kept over the shim's own `fs`. Node 24.11.1's
// `internal/repl/history`, with its primordials written as the methods they call and its validators as this package's
// argument errors (events-validate.ts, which build Node's whole error). The shim has no permission model, so a file is always allowed.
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

import { debuglog } from 'util'
import { join } from 'path/posix'
import fsPromises from '../fs/promises.js'
import { invalidArgType, outOfRange } from './events-validate.js'
import { homedir } from './os.js'
import { clearTimeout, setTimeout } from './timers.js'
import { reverseString } from './readline-utils.js'

// The debounce is to guard against code pasted into the REPL.
const kDebounceHistoryMS = 15
const kHistorySize = 30

// Class fields
const kTimer = Symbol('_kTimer')
const kWriting = Symbol('_kWriting')
const kPending = Symbol('_kPending')
const kRemoveHistoryDuplicates = Symbol('_kRemoveHistoryDuplicates')
const kHistoryHandle = Symbol('_kHistoryHandle')
const kHistoryPath = Symbol('_kHistoryPath')
const kContext = Symbol('_kContext')
const kIsFlushing = Symbol('_kIsFlushing')
const kHistory = Symbol('_kHistory')
const kSize = Symbol('_kSize')
const kIndex = Symbol('_kIndex')

// Class methods
const kNormalizeLineEndings = Symbol('_kNormalizeLineEndings')
const kWriteToOutput = Symbol('_kWriteToOutput')
const kOnLine = Symbol('_kOnLine')
const kOnExit = Symbol('_kOnExit')
const kInitializeHistory = Symbol('_kInitializeHistory')
const kHandleHistoryInitError = Symbol('_kHandleHistoryInitError')
const kValidateOptions = Symbol('_kValidateOptions')
const kResolveHistoryPath = Symbol('_kResolveHistoryPath')
const kReplHistoryMessage = Symbol('_kReplHistoryMessage')
const kFlushHistory = Symbol('_kFlushHistory')
const kGetHistoryPath = Symbol('_kGetHistoryPath')

let debug: ((...args: unknown[]) => void) | undefined
function log (...args: unknown[]): void {
  debug ??= debuglog('repl') as (...args: unknown[]) => void
  debug(...args)
}

/** What the history manager reads and calls on the interface that owns it. */
export interface ReplHistoryContext {
  line: string
  historySize?: number
  closed?: boolean
  _historyPrev?: (() => unknown) | undefined
  _writeToOutput?: (message: string) => void
  _refreshLine?: () => void
  emit: (event: string, ...args: unknown[]) => unknown
  on: (event: string, listener: (...args: any[]) => void) => unknown
  once: (event: string, listener: (...args: any[]) => void) => unknown
  off: (event: string, listener: (...args: any[]) => void) => unknown
  pause: () => unknown
  resume: () => unknown
}

export interface ReplHistoryOptions {
  history?: string[]
  size?: number
  filePath?: string
  removeHistoryDuplicates?: boolean
}

type ReadyCallback = (error: Error | null, context: ReplHistoryContext) => unknown

/** The part of a `FileHandle` the history file uses. */
interface HistoryFile {
  truncate: (length: number) => Promise<void>
  write: (data: string, position: number, encoding: string) => Promise<unknown>
  close: () => Promise<void>
}

export class ReplHistory {
  declare historyPrev: (() => unknown) | undefined;
  declare [kHistoryPath]: string | undefined;
  declare [kContext]: ReplHistoryContext;
  declare [kTimer]: ReturnType<typeof setTimeout> | null;
  declare [kWriting]: boolean;
  declare [kPending]: boolean;
  declare [kRemoveHistoryDuplicates]: boolean;
  declare [kHistoryHandle]: HistoryFile | null;
  declare [kIsFlushing]: boolean;
  declare [kSize]: number;
  declare [kHistory]: string[];
  declare [kIndex]: number

  constructor (context: ReplHistoryContext, options: ReplHistoryOptions) {
    this[kValidateOptions](options)

    this[kHistoryPath] = ReplHistory[kGetHistoryPath](options)
    this[kContext] = context
    this[kTimer] = null
    this[kWriting] = false
    this[kPending] = false
    this[kRemoveHistoryDuplicates] = options.removeHistoryDuplicates ?? false
    this[kHistoryHandle] = null
    this[kIsFlushing] = false
    this[kSize] = options.size ?? context.historySize ?? kHistorySize
    this[kHistory] = options.history ?? []
    this[kIndex] = -1
  }

  initialize (onReadyCallback: ReadyCallback): unknown {
    // Empty string disables persistent history
    if (this[kHistoryPath] === '') {
      // Save a reference to the context's original _historyPrev
      this.historyPrev = this[kContext]._historyPrev
      this[kContext]._historyPrev = this[kReplHistoryMessage].bind(this)
      return onReadyCallback(null, this[kContext])
    }

    const resolvedPath = this[kResolveHistoryPath]()
    if (resolvedPath === null || resolvedPath === undefined || resolvedPath === '') {
      ReplHistory[kWriteToOutput](
        this[kContext],
        '\nError: Could not get the home directory.\n' +
        'REPL session history will not be persisted.\n'
      )

      // Save a reference to the context's original _historyPrev
      this.historyPrev = this[kContext]._historyPrev
      this[kContext]._historyPrev = this[kReplHistoryMessage].bind(this)
      return onReadyCallback(null, this[kContext])
    }

    this[kContext].pause()

    this[kInitializeHistory](onReadyCallback).catch((err: unknown) => {
      this[kHandleHistoryInitError](err, onReadyCallback)
    })
  }

  addHistory (isMultiline?: boolean, lastCommandErrored?: boolean): string {
    const line = this[kContext].line

    if (line.length === 0) return ''

    // If the history is disabled then return the line
    if (this[kSize] === 0) return line

    // If the trimmed line is empty then return the line
    if (line.trim().length === 0) return line

    // This is necessary because each line would be saved in the history while creating
    // a new multiline, and we don't want that.
    if (isMultiline === true && this[kIndex] === -1) {
      this[kHistory].shift()
    } else if (lastCommandErrored === true) {
      // If the last command errored and we are trying to edit the history to fix it
      // remove the broken one from the history
      this[kHistory].shift()
    }

    const normalizedLine = ReplHistory[kNormalizeLineEndings](line, '\n', '\r')

    if (this[kHistory].length === 0 || this[kHistory][0] !== normalizedLine) {
      if (this[kRemoveHistoryDuplicates]) {
        // Remove older history line if identical to new one
        const dupIndex = this[kHistory].indexOf(line)
        if (dupIndex !== -1) this[kHistory].splice(dupIndex, 1)
      }

      // Add the new line to the history
      this[kHistory].unshift(normalizedLine)

      // Only store so many
      if (this[kHistory].length > this[kSize]) { this[kHistory].pop() }
    }

    this[kIndex] = -1

    const newest = this[kHistory][0] as string
    const finalLine = isMultiline === true ? reverseString(newest) : newest

    // The listener could change the history object, possibly
    // to remove the last added entry if it is sensitive and should
    // not be persisted in the history, like a password
    // Emit history event to notify listeners of update
    this[kContext].emit('history', this[kHistory])

    return finalLine
  }

  canNavigateToNext (): boolean {
    return this[kIndex] > -1 && this[kHistory].length > 0
  }

  navigateToNext (substringSearch?: string | null): string | null {
    if (!this.canNavigateToNext()) {
      return null
    }
    const search = substringSearch || ''
    let index = this[kIndex] - 1

    while (
      index >= 0 &&
      (!(this[kHistory][index] as string).startsWith(search) ||
        this[kContext].line === this[kHistory][index])
    ) {
      index--
    }

    this[kIndex] = index

    if (index === -1) {
      return search
    }

    return ReplHistory[kNormalizeLineEndings](this[kHistory][index] as string, '\r', '\n')
  }

  canNavigateToPrevious (): boolean {
    return this[kHistory].length !== this[kIndex] && this[kHistory].length > 0
  }

  navigateToPrevious (substringSearch: string | null = ''): string | null {
    if (!this.canNavigateToPrevious()) {
      return null
    }
    const search = substringSearch || ''
    let index = this[kIndex] + 1

    while (
      index < this[kHistory].length &&
      (!(this[kHistory][index] as string).startsWith(search) ||
        this[kContext].line === this[kHistory][index])
    ) {
      index++
    }

    this[kIndex] = index

    if (index === this[kHistory].length) {
      return search
    }

    return ReplHistory[kNormalizeLineEndings](this[kHistory][index] as string, '\r', '\n')
  }

  get size (): number { return this[kSize] }
  get isFlushing (): boolean { return this[kIsFlushing] }
  get history (): string[] { return this[kHistory] }
  set history (value: string[]) { this[kHistory] = value }
  get index (): number { return this[kIndex] }
  set index (value: number) { this[kIndex] = value }

  // Start private methods

  static [kGetHistoryPath] (options: ReplHistoryOptions): string | undefined {
    let historyPath = options.filePath
    if (typeof historyPath === 'string') {
      historyPath = historyPath.trim()
    }
    return historyPath
  }

  static [kNormalizeLineEndings] (line: string, from: string, to: string): string {
    // Multiline history entries are saved reversed
    // History is structured with the newest entries at the top
    // and the oldest at the bottom. Multiline histories, however, only occupy
    // one line in the history file. When loading multiline history with
    // an old node binary, the history will be saved in the old format.
    // This is why we need to reverse the multilines.
    // Reversing the multilines is necessary when adding / editing and displaying them
    return reverseString(line, from, to)
  }

  static [kWriteToOutput] (context: ReplHistoryContext, message: string): void {
    if (typeof context._writeToOutput === 'function') {
      context._writeToOutput(message)
      if (typeof context._refreshLine === 'function') {
        context._refreshLine()
      }
    }
  }

  [kResolveHistoryPath] (): string | null | undefined {
    if (this[kHistoryPath] === undefined || this[kHistoryPath] === '') {
      try {
        this[kHistoryPath] = join(homedir(), '.node_repl_history')
        return this[kHistoryPath]
      } catch (err) {
        log((err as Error).stack)
        return null
      }
    }
    return this[kHistoryPath]
  }

  [kValidateOptions] (options: ReplHistoryOptions): void {
    if (typeof options.history !== 'undefined') {
      if (!Array.isArray(options.history)) throw invalidArgType('history', 'Array', options.history)
    }
    if (typeof options.size !== 'undefined') {
      const size: unknown = options.size
      if (typeof size !== 'number') throw invalidArgType('size', 'number', size)
      if (size < 0 || Number.isNaN(size)) throw outOfRange('size', '>= 0', size)
    }
  }

  async [kInitializeHistory] (onReadyCallback: ReadyCallback): Promise<unknown> {
    const path = this[kHistoryPath] as string
    try {
      // Open and close file first to ensure it exists
      // History files are conventionally not readable by others
      // 0o0600 = read/write for owner only
      const hnd = await fsPromises.open(path, 'a+', 0o0600)
      await hnd.close()

      let data: string
      try {
        data = await fsPromises.readFile(path, 'utf8') as string
      } catch (err) {
        return this[kHandleHistoryInitError](err, onReadyCallback)
      }

      if (data !== '') {
        this[kHistory] = data.split(/\r?\n+/, this[kSize])
      } else {
        this[kHistory] = []
      }

      const handle = await fsPromises.open(path, 'r+') as unknown as HistoryFile
      this[kHistoryHandle] = handle

      await handle.truncate(0)

      this[kContext].on('line', this[kOnLine].bind(this))
      this[kContext].once('exit', this[kOnExit].bind(this))

      this[kContext].once('flushHistory', () => {
        if (this[kContext].closed !== true) {
          this[kContext].resume()
          onReadyCallback(null, this[kContext])
        }
      })

      await this[kFlushHistory]()
    } catch (err) {
      return this[kHandleHistoryInitError](err, onReadyCallback)
    }
  }

  [kHandleHistoryInitError] (err: unknown, onReadyCallback: ReadyCallback): unknown {
    // Cannot open history file.
    // Don't crash, just don't persist history.
    ReplHistory[kWriteToOutput](
      this[kContext],
      '\nError: Could not open history file.\n' +
      'REPL session history will not be persisted.\n'
    )
    log((err as Error).stack)

    // Save a reference to the context's original _historyPrev
    this.historyPrev = this[kContext]._historyPrev
    this[kContext]._historyPrev = this[kReplHistoryMessage].bind(this)
    this[kContext].resume()
    return onReadyCallback(null, this[kContext])
  }

  [kOnLine] (): void {
    this[kIsFlushing] = true

    if (this[kTimer] !== null) {
      clearTimeout(this[kTimer])
    }

    this[kTimer] = setTimeout(() => { void this[kFlushHistory]() }, kDebounceHistoryMS)
  }

  async [kFlushHistory] (): Promise<void> {
    this[kTimer] = null
    if (this[kWriting]) {
      this[kPending] = true
      return
    }

    this[kWriting] = true
    const historyData = this[kHistory].join('\n')

    try {
      await (this[kHistoryHandle] as HistoryFile).write(historyData, 0, 'utf8')
      this[kWriting] = false

      if (this[kPending]) {
        this[kPending] = false
        this[kOnLine]()
      } else {
        this[kIsFlushing] = this[kTimer] !== null
        if (!this[kIsFlushing]) {
          this[kContext].emit('flushHistory')
        }
      }
    } catch (err) {
      this[kWriting] = false
      log('Error writing history file:', err)
    }
  }

  async [kOnExit] (): Promise<void> {
    if (this[kIsFlushing]) {
      this[kContext].once('flushHistory', this[kOnExit].bind(this))
      return
    }
    this[kContext].off('line', this[kOnLine].bind(this))

    if (this[kHistoryHandle] !== null) {
      try {
        await this[kHistoryHandle].close()
      } catch (err) {
        log('Error closing history file:', err)
      }
    }
  }

  [kReplHistoryMessage] (): unknown {
    if (this[kHistory].length === 0) {
      ReplHistory[kWriteToOutput](
        this[kContext],
        '\nPersistent history support disabled. ' +
        'Set the NODE_REPL_HISTORY environment\nvariable to ' +
        'a valid, user-writable path to enable.\n'
      )
    }
    // First restore the original method on the context
    this[kContext]._historyPrev = this.historyPrev
    // Then call it with the correct context
    return (this[kContext]._historyPrev as () => unknown)()
  }
}
