import { describe, expect, it } from 'vitest'
import { createHarness } from '../harness.js'
import { sink, type RecordedEvent } from './support/run-suite.js'

/**
 * What Node 24.11.1 does with a test declared once the root has ended (measured with a `beforeExit` listener that declares
 * it a tick later): the body runs, the returned promise resolves with nothing, no event reaches a reporter, no exit code is
 * set. A subtest declared after its own parent finished is another case and fails with `parentAlreadyFinished`
 * (lifecycle.test.ts).
 */
describe('a test declared after the root ended', () => {
  async function endedRun (): Promise<{ harness: ReturnType<typeof createHarness>, events: RecordedEvent[], out: ReturnType<typeof sink>, exitCodes: number[] }> {
    const out = sink()
    const exitCodes: number[] = []
    const harness = createHarness({ processEvents: false, setExitCode: (code) => { exitCodes.push(code) }, reporters: [{ reporter: 'spec', destination: out }] })
    const events: RecordedEvent[] = []
    harness.reporter.on('data', (event: RecordedEvent) => { events.push(event) })
    void harness.test('first', () => {})
    await harness.finished()
    return { harness, events, out, exitCodes }
  }

  it('runs its body, resolves with nothing, and reports nothing', async () => {
    const { harness, events, out, exitCodes } = await endedRun()
    const reported = events.length
    const written = out.text()
    const ran: string[] = []
    const result = await harness.test('late', () => { ran.push('test') })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ran).toEqual(['test'])
    expect(result).toBeUndefined()
    expect(events).toHaveLength(reported)
    expect(out.text()).toBe(written)
    expect(exitCodes).toEqual([])
  })

  it('does not fail the run for a late test that throws, and runs a late suite and the tests in it', async () => {
    const { harness, events, out, exitCodes } = await endedRun()
    const reported = events.length
    const written = out.text()
    const ran: string[] = []
    const result = await harness.test('late failing', () => { ran.push('failing'); throw new Error('boom') })
    void harness.describe('late suite', () => { ran.push('suite'); void harness.test('inside', () => { ran.push('inside') }) })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ran).toEqual(['failing', 'suite', 'inside'])
    expect(result).toBeUndefined()
    expect(events).toHaveLength(reported)
    expect(out.text()).toBe(written)
    expect(exitCodes).toEqual([])
  })
})
