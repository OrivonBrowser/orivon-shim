// The keys Node's http.Server holds the classes it builds each request and response from under. The shim's Server keeps
// them in `requestClasses` and answers these keys over it, so code that reads or sets them as Node's own does reaches
// the classes the server uses.

/** Where a server keeps its ServerResponse class. */
export const kServerResponse: unique symbol = Symbol('ServerResponse')

/** Where a server keeps its IncomingMessage class. */
export const kIncomingMessage: unique symbol = Symbol('IncomingMessage')
