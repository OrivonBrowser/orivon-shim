// The support rows of `protocol`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Schemes of the desktop app'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('protocol')('different', 'handle', 'The handler answers the pages\' `fetch` and `XMLHttpRequest`, the elements that load an address (`img`, `video`, ' +
    '`audio`, `source`, `track`, `iframe`, `script`, `link`, `embed`, their `src`, `href`, `srcset` and `poster`), `net.fetch`, `session.fetch` and ' +
    'a `webRequest` redirect. An element is given a `blob:` of the whole answer (media plays once it has all come), and reads back the address the ' +
    'page wrote. A navigation or window load of the scheme, a stylesheet\'s `url()` and a worker\'s script are not served. `handle` of `http`, ' +
    '`https` or `file` intercepts it, never the site\'s own origin, which the site serves.', 'served to fetch and elements, not to navigations'),
  ...of('protocol')('different', 'registerSchemesAsPrivileged', 'Does nothing before `ready`, and throws after it as Electron does: every scheme is ' +
    'served the same, so no privilege changes what a page may do with it.', 'privileges change nothing'),
  ...of('protocol')('works', 'unhandle isProtocolHandled isProtocolRegistered isProtocolIntercepted unregisterProtocol uninterceptProtocol', '', ''),
  ...of('protocol')('different', 'registerFileProtocol registerBufferProtocol registerStringProtocol registerHttpProtocol registerStreamProtocol ' +
    'interceptFileProtocol interceptBufferProtocol interceptStringProtocol interceptHttpProtocol interceptStreamProtocol',
    'The callback\'s answer is served as a handler of `protocol.handle` is, with the same reach. `registerHttpProtocol` sends the address the ' +
    'callback names over `net.fetch`; an `uploadData` of a file or a blob is not read.', 'served as protocol.handle is')
]
