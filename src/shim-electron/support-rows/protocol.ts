// The support rows of `protocol`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Schemes of the desktop app'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('protocol')('different', 'handle', 'The handler answers the pages\' `fetch` and `XMLHttpRequest`, the elements that load an address (`img`, `video`, ' +
    '`audio`, `source`, `track`, `iframe`, `script`, `link`, `embed`, their `src`, `href`, `srcset` and `poster`), `net.fetch`, `session.fetch` and ' +
    'a `webRequest` redirect. An element is given a `blob:` of the whole answer (media plays once it has all come), and reads back the address the ' +
    'page wrote. A view is the exception: its page of another site comes from the network, whatever handles `http` or `https`. A window that loads an address of the scheme, and a link, `location` or a reload of the page it shows, runs the handler\'s document ' +
    'in a frame of the Web3site with the preload and its scripts, at the address\'s path on the Web3site\'s origin (`location.protocol` and ' +
    '`location.origin` are the Web3site\'s, and so are its storage and cookies, so two schemes are not kept apart), with the handler answering its `fetch` of its own paths. A file whose bytes are the Web3site\'s own at ' +
    'that path loads from there, modules, `import()` and `url()` included; a classic script made at run time or inline is evaluated (top-level `let` ' +
    'is its own) where the document\'s `<meta>` policies and its answer\'s `Content-Security-Policy` header let it run (of that header, only the script ' +
    'directives and `sandbox` are applied), a stylesheet or image made at run time is put in as `<style>` or `data:`, and a module made at run time or inline is linked from ' +
    'its source, its imports read through the handler. A page the build lists is shown from the Web3site as the build fitted it, and the handler is not asked for it. A form the ' +
    'page posts reaches the handler with its fields, in its own encoding. A `Worker` at an address of the scheme runs the handler\'s script: from the Web3site where the bytes are its file\'s, else evaluated, where a relative `import` or `importScripts` and ' +
    '`self.location` are not the app\'s; a `SharedWorker` there is not served. `handle` of `http`, `https` or ' +
    '`file` intercepts it, never the site\'s own origin, which the site serves. A document the app did not make under a scheme of its own never has ' +
    'the Web3site\'s origin: an answer of another site given back as it came is that site\'s page, in a `<webview>` under the `web.embed` grant, ' +
    'or in an `<iframe>` a frame sandboxed without `allow-same-origin`, as is a document of another scheme or host than the framing page\'s; a redirect to ' +
    '`data:`, `blob:` or, from another scheme, `file:` is refused; no inline script runs in a document the shim or a `data:` address gives an ' +
    '`<iframe>`, whose policy is the Web3site\'s; a page a handler of `http` or `https` makes itself is shown with an origin ' +
    'of its own, with no preload, no Node and no storage, so an app that intercepts `http://localhost` or an `https` address to serve its own ' +
    'pages (`next-electron-rsc` is one) needs those pages listed by the build or served under a scheme of its own.', 'a page of the app\'s scheme has the site\'s origin', { level: 'partial', limit: 'Schemes are not separate origins, media plays only after the whole answer has come, and some loads (views of other sites, SharedWorker, some scripts) never reach the handler.', fix: 'browser' }),
  ...of('protocol')('different', 'registerSchemesAsPrivileged', 'Does nothing before `ready`, and throws after it as Electron does: every scheme is ' +
    'served the same, so no privilege changes what a page may do with it.', 'privileges change nothing', { level: 'partial', limit: 'Scheme privileges are ignored: every scheme is treated alike.', fix: 'browser' }),
  ...of('protocol')('works', 'unhandle isProtocolHandled isProtocolRegistered isProtocolIntercepted unregisterProtocol uninterceptProtocol', '', ''),
  ...of('protocol')('different', 'registerFileProtocol registerBufferProtocol registerStringProtocol registerHttpProtocol registerStreamProtocol ' +
    'interceptFileProtocol interceptBufferProtocol interceptStringProtocol interceptHttpProtocol interceptStreamProtocol', 'The callback\'s answer is served as a handler of `protocol.handle` is, with the same reach. `registerHttpProtocol` sends the address the ' +
    'callback names over the `fetch` of the session the answer names, else of the one that asked, with the request\'s `credentials` (a `session` ' +
    'of `null` sends no cookie); an `uploadData` of a file or a blob is not read.', 'served as protocol.handle is', { level: 'partial', limit: 'Schemes are not separate origins, media plays only after the whole answer has come, and some loads (views of other sites, SharedWorker, some scripts) never reach the handler.', fix: 'browser' }),
  ...of('protocol')('different', 'registerSource', 'Serves the directories of the app\'s files with the reach a handler of `protocol.handle` has. ' +
    'The bytes of a file are read whole for each request, and a `Range` header is not applied.', 'served as protocol.handle is', { level: 'partial', limit: 'A `Range` header is ignored and each file is read whole for every request.', fix: 'can' }),
  ...of('protocol')('works', 'getSource', '', '')
]
