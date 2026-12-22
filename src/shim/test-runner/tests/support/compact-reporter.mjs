// A `--test-reporter` for Node that prints the reduced events of a run as JSON; record-node.mjs uses it to make fixtures.
import { reduceEvents } from './reduce-events.ts'

export default async function * (source) {
  const events = []
  for await (const event of source) events.push(event)
  yield JSON.stringify(reduceEvents(events), null, 1) + '\n'
}
