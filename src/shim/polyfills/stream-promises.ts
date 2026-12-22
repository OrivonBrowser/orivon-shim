// `stream/promises` module target (module-map.ts): the `promises` object of the page's `stream`, so
// `require('stream/promises') === require('stream').promises` as in Node. `pipeline` and `finished` are the package's
// own: a generator or async function stage, `{ signal }`, `{ end }` and a stream already done are all handled by it.

import stream from 'readable-stream/lib/stream.js'
import { pinNames } from '../pin-names.js'

const { promises } = stream
export const { pipeline, finished } = promises

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(promises, {
  finished: 'finished',
  pipeline: 'pipeline'
})
