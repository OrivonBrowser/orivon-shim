// The support rows of `protocol`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Schemes of the desktop app'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('protocol')('inert', 'handle', 'Does nothing: Orivon serves the site\'s own files. The handler is kept and never called, so the scheme is ' +
    'not served and a request to it fails.', 'does nothing: {0}:// is not served'),
  ...of('protocol')('inert', 'registerSchemesAsPrivileged unhandle', 'Do nothing: Orivon serves the site\'s own files, and no scheme of the app\'s.',
    'does nothing: a scheme of the app\'s is not served'),
  ...of('protocol')('different', 'isProtocolHandled', 'Answers whether `handle` was given the scheme, though nothing serves it.', 'true for a scheme ' +
    'given to handle; nothing serves it'),
  ...of('protocol')('throws', 'registerFileProtocol registerBufferProtocol registerStringProtocol registerHttpProtocol registerStreamProtocol ' +
    'interceptFileProtocol interceptBufferProtocol interceptStringProtocol interceptHttpProtocol interceptStreamProtocol',
    'Throw an error that names the function: a page cannot serve or intercept a scheme.', 'throws: a page cannot serve a scheme')
]
