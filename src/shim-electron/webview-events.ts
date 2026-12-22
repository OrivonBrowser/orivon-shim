// The events of a `<webview>` element, and how each is told from the `webContents` of a guest that is no page of the
// browser's own element.

type Said = ReadonlyArray<readonly [name: string, details: object]>
type Read = (event: Record<string, unknown>, args: unknown[]) => Said

/** Every event the browser's own element has that its page hears. */
export const TAG_EVENTS: readonly string[] = [
  'load-commit', 'did-finish-load', 'did-fail-load', 'did-frame-finish-load', 'did-start-loading', 'did-stop-loading', 'dom-ready',
  'page-title-updated', 'page-favicon-updated', 'enter-html-full-screen', 'leave-html-full-screen', 'console-message', 'found-in-page',
  'will-navigate', 'will-frame-navigate', 'did-start-navigation', 'did-redirect-navigation', 'did-navigate', 'did-frame-navigate',
  'did-navigate-in-page', 'close', 'render-process-gone', 'media-started-playing', 'media-paused', 'did-change-theme-color',
  'update-target-url', 'devtools-open-url', 'devtools-search-query', 'devtools-opened', 'devtools-closed', 'devtools-focused',
  'context-menu', 'focus', 'blur', 'orivon-popup', 'orivon-download'
]

const plain = (name: string): Read => () => [[name, {}]]
const named = (name: string, ...names: string[]): Read => (_event, args) => [[name, Object.fromEntries(names.map((each, at) => [each, args[at]]))]]

/** What the element says for each event of its guest's `webContents`. `context-menu` is not among them: hearing it takes the browser's own menu from the page. */
export const TAG_SAID: Readonly<Record<string, Read>> = {
  'did-start-loading': plain('did-start-loading'),
  'did-stop-loading': plain('did-stop-loading'),
  'did-finish-load': plain('did-finish-load'),
  'did-fail-load': named('did-fail-load', 'errorCode', 'errorDescription', 'validatedURL', 'isMainFrame'),
  'did-frame-finish-load': named('did-frame-finish-load', 'isMainFrame', 'frameProcessId', 'frameRoutingId'),
  'dom-ready': plain('dom-ready'),
  'did-start-navigation': named('did-start-navigation', 'url', 'isInPlace', 'isMainFrame', 'frameProcessId', 'frameRoutingId'),
  'did-redirect-navigation': named('did-redirect-navigation', 'url', 'isInPlace', 'isMainFrame', 'frameProcessId', 'frameRoutingId'),
  'will-navigate': named('will-navigate', 'url'),
  'will-frame-navigate': (event) => [['will-frame-navigate', { url: event.url, isMainFrame: event.isMainFrame }]],
  'did-navigate': named('did-navigate', 'url'),
  'did-frame-navigate': (_event, [url, httpResponseCode, httpStatusText, isMainFrame, frameProcessId, frameRoutingId]) => [
    ['load-commit', { url, isMainFrame }],
    ['did-frame-navigate', { url, httpResponseCode, httpStatusText, isMainFrame, frameProcessId, frameRoutingId }]
  ],
  'did-navigate-in-page': named('did-navigate-in-page', 'url', 'isMainFrame', 'frameProcessId', 'frameRoutingId'),
  'page-title-updated': named('page-title-updated', 'title', 'explicitSet'),
  'page-favicon-updated': named('page-favicon-updated', 'favicons'),
  'did-change-theme-color': named('did-change-theme-color', 'themeColor'),
  'update-target-url': named('update-target-url', 'url'),
  'enter-html-full-screen': plain('enter-html-full-screen'),
  'leave-html-full-screen': plain('leave-html-full-screen'),
  'media-started-playing': plain('media-started-playing'),
  'media-paused': plain('media-paused'),
  'found-in-page': named('found-in-page', 'result'),
  'render-process-gone': named('render-process-gone', 'details'),
  'console-message': (_event, [level, message, line, sourceId]) => [['console-message', { level, message, line, sourceId }]],
  'ipc-message-host': (event, [channel, args]) => [['ipc-message', { frameId: [event.processId, event.frameId], channel, args }]],
  focus: plain('focus'),
  blur: plain('blur')
}
