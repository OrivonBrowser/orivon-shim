// A `--test-reporter` for Node that prints which tests passed and failed, as `reduceOutcomes` reduces them; record-snapshot.mjs reads it.
import { reduceOutcomes } from './snapshot-scenarios.ts'

export default async function * (source) {
  const events = []
  for await (const event of source) events.push(event)
  yield JSON.stringify(reduceOutcomes(events)) + '\n'
}
