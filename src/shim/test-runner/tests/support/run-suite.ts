// Runs a suite on a harness of its own and hands back what happened: every event in order, what each reporter wrote,
// and the exit codes it asked for. Nothing here touches `process`, so a run cannot disturb the test runner running it.

import { createHarness, type Harness } from '../../harness.js'
import type { ReporterOption, TestRunnerOptions } from '../../options.js'

export interface RecordedEvent { type: string, data: any }

export interface Outcome {
  events: RecordedEvent[]
  /** Everything written to the sink, in order. */
  output: string
  exitCodes: number[]
}

/** A destination that keeps what it is given. */
export function sink (): { write: (chunk: string) => boolean, text: () => string } {
  let text = ''
  return { write: (chunk) => { text += chunk; return true }, text: () => text }
}

/** Events of one type, or of the types given, in the order they were emitted. */
export function eventsOf (outcome: Outcome, ...types: string[]): RecordedEvent[] {
  return outcome.events.filter((event) => types.includes(event.type))
}

/** `type name` lines of the pass, fail and start events: a compact way to compare an order. */
export function trace (outcome: Outcome): string[] {
  return outcome.events
    .filter((event) => ['test:start', 'test:pass', 'test:fail'].includes(event.type))
    .map((event) => `${event.type.slice(5)} ${'  '.repeat(event.data.nesting)}${event.data.name as string}`)
}

export async function runSuite (declare: (harness: Harness) => void | Promise<void>, options: TestRunnerOptions = {}): Promise<Outcome> {
  const out = sink()
  const exitCodes: number[] = []
  const reporters: ReporterOption[] = options.reporters ?? [{ reporter: 'spec', destination: out }]
  const harness = createHarness({ processEvents: false, setExitCode: (code) => { exitCodes.push(code) }, cwd: '/fx', ...options, reporters })
  const events: RecordedEvent[] = []
  harness.reporter.on('data', (event: RecordedEvent) => { events.push(event) })
  await declare(harness)
  await harness.finished()
  return { events, output: out.text(), exitCodes }
}
