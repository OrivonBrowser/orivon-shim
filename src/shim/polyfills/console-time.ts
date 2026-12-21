// The timers behind `console.time`, `console.timeLog` and `console.timeEnd`: Node 24.11.1's `time`, `timeLog`, `timeEnd` and
// `formatTime` (lib/internal/util/debuglog.js) over `process.hrtime`, read when they run, so a clock a test replaces is the
// one they read. Node also writes a trace event for each call; a page has no trace sink, so those are not written.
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

/** A moment as `process.hrtime()` gives it: seconds and nanoseconds. */
export type Moment = [number, number]

/** The label's start times of one console. */
export type TimesStore = Map<string, Moment>

export type LogImpl = (label: string, formatted: string, args?: unknown[]) => void

const kSecond = 1000
const kMinute = 60 * kSecond
const kHour = 60 * kMinute

function pad (value: number | string): string {
  return `${value}`.padStart(2, '0')
}

/** `process.hrtime` where the page has it, else the page's clock cut into the same two parts. */
function hrtime (previous?: Moment): Moment {
  const clock = globalThis.process?.hrtime
  if (typeof clock === 'function') return (previous === undefined ? clock() : clock(previous)) as Moment
  const now = performance.now()
  const moment: Moment = [Math.floor(now / 1000), Math.floor((now % 1000) * 1e6)]
  if (previous === undefined) return moment
  let seconds = moment[0] - previous[0]
  let nanos = moment[1] - previous[1]
  if (nanos < 0) { seconds -= 1; nanos += 1e9 }
  return [seconds, nanos]
}

/** An elapsed time as Node writes it: `12.5ms`, `1.500s`, or `m:ss.mmm (m:ss.mmm)` once a minute has passed, `h:mm:ss.mmm (h:m:ss.mmm)` past an hour. */
export function formatTime (elapsed: number): string {
  let ms = elapsed
  let hours = 0
  let minutes = 0
  let seconds = 0

  if (ms >= kSecond) {
    if (ms >= kMinute) {
      if (ms >= kHour) {
        hours = Math.floor(ms / kHour)
        ms = ms % kHour
      }
      minutes = Math.floor(ms / kMinute)
      ms = ms % kMinute
    }
    seconds = ms / kSecond
  }

  if (hours !== 0 || minutes !== 0) {
    const [whole = '', fraction = ''] = seconds.toFixed(3).split('.', 2)
    const lead = hours !== 0 ? `${hours}:${pad(minutes)}` : String(minutes)
    return `${lead}:${pad(whole)}.${fraction} (${hours !== 0 ? 'h:m' : ''}m:ss.mmm)`
  }

  if (seconds !== 0) return `${seconds.toFixed(3)}s`

  return `${Number(ms.toFixed(3))}ms`
}

function emitWarning (message: string): void {
  globalThis.process.emitWarning(message)
}

function timeLogImpl (timesStore: TimesStore, implementation: string, logImp: LogImpl, label: string, args?: unknown[]): void {
  const started = timesStore.get(label)
  if (started === undefined) {
    emitWarning(`No such label '${label}' for ${implementation}`)
    return
  }

  const duration = hrtime(started)
  const ms = duration[0] * 1000 + duration[1] / 1e6
  const formatted = formatTime(ms)

  if (args === undefined) logImp(label, formatted)
  else logImp(label, formatted, args)
}

export function time (timesStore: TimesStore, implementation: string, logLabel: unknown = 'default'): void {
  // Coerces everything other than Symbol to a string
  const label = `${logLabel as string}`
  if (timesStore.has(label)) {
    emitWarning(`Label '${label}' already exists for ${implementation}`)
    return
  }
  timesStore.set(label, hrtime())
}

export function timeEnd (timesStore: TimesStore, implementation: string, logImpl: LogImpl, logLabel: unknown = 'default'): void {
  const label = `${logLabel as string}`
  timeLogImpl(timesStore, implementation, logImpl, label)
  timesStore.delete(label)
}

export function timeLog (timesStore: TimesStore, implementation: string, logImpl: LogImpl, logLabel: unknown = 'default', args?: unknown[]): void {
  const label = `${logLabel as string}`
  timeLogImpl(timesStore, implementation, logImpl, label, args)
}
