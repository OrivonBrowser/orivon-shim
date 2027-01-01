// The support rows of `webUtils`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The path of a file a person gave the page'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('webUtils', 'renderer')('different', 'getPathForFile', 'Answers a stand-in path under `/orivon/picked/` over the file\'s own bytes, the same one for the same ' +
    '`File`. The asynchronous `fs` calls read it; the synchronous ones throw `ENOSYS`, writing to it is ' +
    'refused, and nothing beside it can be reached, so a program that writes its result next to the file it ' +
    'read cannot. A `Blob` that is no `File` answers `\'\'`, and a `File` made by script, which Electron answers ' +
    '`\'\'` for, answers a path too.', 'a stand-in path: asynchronous reads only', { level: 'partial', limit: 'The path is a stand-in, to protect the person\'s files: only asynchronous reads, no synchronous calls, no writing and nothing beside the file.', fix: 'rule' })
]
