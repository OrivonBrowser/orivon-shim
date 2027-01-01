// The support rows of `webFrameMain`.

import { each, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The frames of the app\'s pages, as main reaches them'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('webFrameMain')('different', 'fromId fromFrameToken', 'Answer a frame of the app\'s pages: the page of a window or a view, and the ' +
    '`iframe`s in it. The ids are the shim\'s own, and a frame\'s token is made from its id.', 'answers a frame of the app\'s pages'),
  ...each('webFrameMain')('different', 'url origin name routingId processId osProcessId frameTreeNodeId frameToken visibilityState detached isDestroyed ' +
    'parent top frames framesInSubtree', 'The frame as the page reads it. The ids are the app\'s own, and a frame of another origin answers its ' +
    'element\'s address and name.', 'the frame as the page reads it', { level: 'partial', limit: 'Of a frame of another origin only its element\'s address and name are known, to protect other sites.', fix: 'rule' }),
  ...each('webFrameMain')('different', 'executeJavaScript reload', 'Runs in, or reloads, the frame; a frame of another origin cannot be reached and ' +
    'refuses to run code.', 'not in a frame of another origin', { level: 'partial', limit: 'A frame of another origin cannot be reached, to protect other sites.', fix: 'rule' }),
  ...each('webFrameMain')('different', 'ipc send postMessage', 'The main frame\'s are those of its `webContents`. A child frame hears nothing, as in ' +
    'Electron where no preload runs in subframes.', 'the main frame only'),
  ...each('webFrameMain')('different', 'copyVideoFrameAt saveVideoFrameAs', 'As those of the `webContents`, at a point of the frame\'s own ' +
    'viewport; in a frame of another origin they do nothing.', 'not in a frame of another origin', { level: 'partial', limit: 'A frame of another origin cannot be reached, to protect other sites.', fix: 'rule' }),
  ...each('webFrameMain')('different', 'collectJavaScriptCallStack', 'A document that did not opt in with `Document-Policy` (read from its ' +
    'address) answers Chromium\'s sentence saying so. One that did gets what Electron gives a frame running no script, a promise that does not ' +
    'settle: a page cannot stop a script to read its stack.', 'no stack is read', { level: 'partial', limit: 'A running frame\'s stack cannot be collected: the promise never settles.', fix: 'core' }),
  ...each('webFrameMain')('different', 'printToPDF', 'Does what `webContents.printToPDF` does, of the frame\'s document. It rejects for a frame of another ' +
    'origin.', 'pages are pictures with invisible text over them', { level: 'partial', limit: 'A frame of another origin cannot be reached, to protect other sites.', fix: 'rule' })
]
