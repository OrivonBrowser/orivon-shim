// The support rows of `contentTracing`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The browser\'s tracing'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('contentTracing')('rejects', 'enableHeapProfiling getCategories getTraceBufferUsage startRecording stopRecording', 'Reject with an error that names the function: tracing is the browser\'s.', 'rejects: tracing is the browser\'s')
]
