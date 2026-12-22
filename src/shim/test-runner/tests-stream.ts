// The stream of test events (`TestsStream`, Node's `internal/test_runner/tests_stream`): an object-mode Readable that
// also emits each event by name, so a listener on `test:pass` and a reporter reading the stream see the same events.
// It buffers without limit, so a reporter that reads late loses nothing.

import { Readable } from 'stream'

export const kEmitMessage = Symbol('kEmitMessage')

export interface Directive { skip?: string | true, todo?: string | true }

/** Where a test was declared, as the events spread it: `{ line, column, file }`, or nothing. */
export type EventLocation = { line: number, column: number, file: string } | undefined

export class TestsStream extends Readable {
  #buffer: unknown[]
  #canPush: boolean

  constructor () {
    super({ objectMode: true, highWaterMark: Number.MAX_SAFE_INTEGER })
    this.#buffer = []
    this.#canPush = true
  }

  override _read (): void {
    this.#canPush = true

    while (this.#buffer.length > 0) {
      const obj = this.#buffer.shift()

      if (!this.#tryPush(obj)) return
    }
  }

  fail (nesting: number, loc: EventLocation, testNumber: number, name: string, details: object, directive: Directive | undefined): void {
    this[kEmitMessage]('test:fail', { __proto__: null, name, nesting, testNumber, details, ...loc, ...directive })
  }

  ok (nesting: number, loc: EventLocation, testNumber: number, name: string, details: object, directive: Directive | undefined): void {
    this[kEmitMessage]('test:pass', { __proto__: null, name, nesting, testNumber, details, ...loc, ...directive })
  }

  complete (nesting: number, loc: EventLocation, testNumber: number, name: string, details: object, directive: Directive | undefined): void {
    this[kEmitMessage]('test:complete', { __proto__: null, name, nesting, testNumber, details, ...loc, ...directive })
  }

  plan (nesting: number, loc: EventLocation, count: number): void {
    this[kEmitMessage]('test:plan', { __proto__: null, nesting, count, ...loc })
  }

  getSkip (reason: string | undefined = undefined): Directive {
    return { __proto__: null, skip: reason ?? true } as Directive
  }

  getTodo (reason: string | undefined = undefined): Directive {
    return { __proto__: null, todo: reason ?? true } as Directive
  }

  enqueue (nesting: number, loc: EventLocation, name: string, type: string): void {
    this[kEmitMessage]('test:enqueue', { __proto__: null, nesting, name, type, ...loc })
  }

  dequeue (nesting: number, loc: EventLocation, name: string, type: string): void {
    this[kEmitMessage]('test:dequeue', { __proto__: null, nesting, name, type, ...loc })
  }

  start (nesting: number, loc: EventLocation, name: string): void {
    this[kEmitMessage]('test:start', { __proto__: null, nesting, name, ...loc })
  }

  diagnostic (nesting: number, loc: EventLocation, message: string, level = 'info'): void {
    this[kEmitMessage]('test:diagnostic', { __proto__: null, nesting, message, level, ...loc })
  }

  coverage (nesting: number, loc: EventLocation, summary: unknown): void {
    this[kEmitMessage]('test:coverage', { __proto__: null, nesting, summary, ...loc })
  }

  summary (nesting: number, file: string | undefined, success: boolean, counts: object, duration_ms: number): void {
    this[kEmitMessage]('test:summary', { __proto__: null, success, counts, duration_ms, file })
  }

  end (): void {
    this.#tryPush(null)
  }

  [kEmitMessage] (type: string, data: object): void {
    this.emit(type, data)
    this.#tryPush({ type, data })
  }

  #tryPush (message: unknown): boolean {
    if (this.#canPush) {
      this.#canPush = this.push(message)
    } else {
      this.#buffer.push(message)
    }

    return this.#canPush
  }
}
