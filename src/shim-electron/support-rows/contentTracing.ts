// The support rows of `contentTracing`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The browser\'s tracing'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('contentTracing')('partial', 'getCategories startRecording stopRecording getTraceBufferUsage',
    'Write a trace file (`traceEvents`, `metadata`) of what the app\'s pages can observe: `performance` marks and measures, navigation, resource ' +
    'and paint timing, long tasks, event timing, `console.timeStamp`, and a CPU profile where the page may take one. Nothing of another ' +
    'process, of Chromium\'s own threads or of `trace_events` categories is in it, and `getCategories` lists only the categories it can write.',
    'traces what the pages can observe'),
  ...of('contentTracing')('different', 'enableHeapProfiling', 'Resolves and records nothing: a page does not reach Chromium\'s allocators.', 'records no heap profile')
]
