// What `FileHandle#readLines` returns: the lines of the handle's read stream, shaped as a `readline.Interface` for what
// callers of it use: `on('line')`, `on('close')`, `close()`, `pause()`, `resume()`, `for await`, `input`, `closed` and
// `Symbol.dispose`. It is not a `readline.Interface` and is not an instance of one: no prompt, no history, no terminal and
// no `question()`. Lines are split as Node's non-terminal Interface splits them with `crlfDelay: Infinity`: at `\n`, `\r\n`
// and a lone `\r`, a `\r\n` cut between two chunks still one ending, the last line emitted at the end of the input
// even without a newline.

import { EventEmitter } from 'events'
import { StringDecoder } from 'string_decoder'
import type { Readable } from 'stream'
import { codedError } from '../node-errors.js'

const LINE_ENDING = /\r?\n|\r(?!\n)/g

/** Node's `events.on` buffers this many lines before it pauses the emitter, and resumes it once the reader has caught up. */
const HIGH_WATER_MARK = 1024
const LOW_WATER_MARK = 1

function useAfterClose (): Error & { code: string } {
  return codedError(Error, 'ERR_USE_AFTER_CLOSE', 'readline was closed')
}

export class Interface extends EventEmitter {
  readonly input: Readable
  readonly terminal = false
  readonly crlfDelay = Infinity
  line = ''
  /** `undefined` until the interface is closed, as Node's is. */
  closed: boolean | undefined
  paused: boolean | undefined
  private readonly decoder = new StringDecoder('utf8')
  /** The unfinished last line of what has come so far. */
  private partial: string | null = null
  /** The last chunk ended in `\r`: a `\n` beginning the next belongs to the same ending. */
  private sawReturn = false
  private lineStream: AsyncIterableIterator<string> | undefined

  constructor (input: Readable) {
    super()
    this.input = input
    const onError = (error: Error): void => { this.emit('error', error) }
    const onData = (data: string | Uint8Array): void => { this.write(data) }
    const onEnd = (): void => {
      if (this.partial !== null && this.partial.length > 0) this.emit('line', this.partial)
      this.close()
    }
    input.on('error', onError)
    input.on('data', onData)
    input.on('end', onEnd)
    this.once('close', () => {
      input.removeListener('data', onData)
      input.removeListener('error', onError)
      input.removeListener('end', onEnd)
    })
    input.resume()
  }

  /** Splits what the input gave into lines, emitting each one, and keeps the unfinished last line for the next chunk. */
  private write (data: string | Uint8Array): void {
    let text = typeof data === 'string' ? data : this.decoder.write(data as Buffer)
    if (this.sawReturn) {
      if (text.startsWith('\n')) text = text.slice(1)
      this.sawReturn = false
    }
    if (!text.match(LINE_ENDING)) {
      if (text !== '') this.partial = (this.partial ?? '') + text
      return
    }
    const whole = (this.partial ?? '') + text
    this.partial = null
    this.sawReturn = whole.endsWith('\r')
    let start = 0
    const lines: string[] = []
    for (const ending of whole.matchAll(LINE_ENDING)) {
      lines.push(whole.slice(start, ending.index))
      start = ending.index + ending[0].length
    }
    this.partial = whole.slice(start)
    for (const line of lines) this.emit('line', line)
  }

  /** Stops reading and emits `'close'`, once. The file is not closed: the stream does that when it ends. */
  close (): void {
    if (this.closed === true) return
    this.pause()
    this.closed = true
    this.emit('close')
  }

  pause (): this | undefined {
    if (this.closed === true) throw useAfterClose()
    if (this.paused === true) return undefined
    this.input.pause()
    this.paused = true
    this.emit('pause')
    return this
  }

  resume (): this | undefined {
    if (this.closed === true) throw useAfterClose()
    if (this.paused !== true) return undefined
    this.input.resume()
    this.paused = false
    this.emit('resume')
    return this
  }

  /** The lines still to come, as `events.on(interface, 'line')` gives them: lines emitted before the first read are kept, and it ends at `'close'`. */
  [Symbol.asyncIterator] (): AsyncIterableIterator<string> {
    this.lineStream ??= linesOf(this)
    return this.lineStream
  }

  [Symbol.dispose] (): void { this.close() }
}

/** An async iterator over `source`'s `'line'` events, listening from the moment it is made. */
function linesOf (source: Interface): AsyncIterableIterator<string> {
  const unread: string[] = []
  const waiting: Array<{ resolve: (result: IteratorResult<string>) => void, reject: (error: unknown) => void }> = []
  let failure: { error: unknown } | undefined
  let finished = false
  let held = false

  const finish = (): void => {
    finished = true
    source.removeListener('line', onLine)
    source.removeListener('error', onError)
    source.removeListener('close', onClose)
    for (const reader of waiting.splice(0)) reader.resolve({ value: undefined, done: true })
  }
  function onLine (line: string): void {
    const reader = waiting.shift()
    if (reader !== undefined) {
      reader.resolve({ value: line, done: false })
      return
    }
    unread.push(line)
    if (unread.length > HIGH_WATER_MARK && !held && source.closed !== true) {
      held = true
      source.pause()
    }
  }
  function onError (error: Error): void {
    const reader = waiting.shift()
    if (reader !== undefined) reader.reject(error)
    else failure = { error }
    finish()
  }
  function onClose (): void { finish() }
  source.on('line', onLine)
  source.on('error', onError)
  source.on('close', onClose)

  const iterator: AsyncIterableIterator<string> = {
    async next (): Promise<IteratorResult<string>> {
      const line = unread.shift()
      if (line !== undefined) {
        if (held && unread.length < LOW_WATER_MARK && source.closed !== true) {
          held = false
          source.resume()
        }
        return { value: line, done: false }
      }
      if (failure !== undefined) {
        const { error } = failure
        failure = undefined
        throw error
      }
      if (finished) return { value: undefined, done: true }
      return await new Promise<IteratorResult<string>>((resolve, reject) => { waiting.push({ resolve, reject }) })
    },
    async return (): Promise<IteratorResult<string>> {
      finish()
      return { value: undefined, done: true }
    },
    async throw (error: unknown): Promise<IteratorResult<string>> {
      finish()
      throw error
    },
    [Symbol.asyncIterator] () { return iterator }
  }
  return iterator
}
