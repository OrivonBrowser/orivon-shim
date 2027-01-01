// The support rows of `contentTracing`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The browser\'s tracing'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('contentTracing')('different', 'startRecording', 'Records what the app\'s pages can observe: `performance` marks and measures, navigation, ' +
    'resource and paint timing, long tasks, event timing, `console.timeStamp`, and a CPU profile where the page may take one, under Chromium\'s ' +
    'event names. A trace holds nothing of another process, of Chromium\'s own threads or of `trace_events` categories, its events carry no frame ' +
    'or connection ids, and its times count from the Unix epoch.', 'traces what the pages can observe', { level: 'partial', limit: 'A trace holds only what the app\'s own pages can see, so that it records nothing of other sites or of the browser.', fix: 'rule' }),
  ...of('contentTracing')('different', 'getCategories stopRecording getTraceBufferUsage', '`getCategories` lists the categories the file can hold. ' +
    '`stopRecording` writes the trace file (`traceEvents`, `metadata`) and resolves with its path. `getTraceBufferUsage` answers how full the ' +
    'shim\'s own buffer of events is.', 'over what the shim records'),
  ...of('contentTracing')('different', 'enableHeapProfiling', 'Resolves and records nothing: a page does not reach Chromium\'s allocators.', 'records no heap profile', { level: 'partial', limit: 'Nothing is recorded: the browser\'s memory holds other sites\' data, so a site cannot profile it.', fix: 'rule' })
]
