// The patterns http/ reads header text with, defined once. A token is a header
// name or a method; the connection and coding patterns match one word inside a
// comma-separated value, as Node's own do.

export const HTTP_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
/** Anything a header value or a status message may not carry. */
export const INVALID_HEADER_CONTENT = /[^\t\x20-\x7e\x80-\xff]/
/** Anything a message's first line may not carry: a line break, or a character that is not one byte on the wire. */
export const INVALID_LINE_CONTENT = /[^\t\x20-\xff]/
export const CONNECTION_CLOSE = /(?:^|\W)close(?:$|\W)/i
export const CONNECTION_KEEP_ALIVE = /(?:^|\W)keep-alive(?:$|\W)/i
export const CONNECTION_UPGRADE = /(?:^|\W)upgrade(?:$|\W)/i
export const CODING_CHUNKED = /(?:^|\W)chunked(?:$|\W)/i
/**
 * One link of an early hint's `Link` header: what Node's pattern accepts. An unquoted `=value` is part of the name's run,
 * so each parameter matches in one way only and text that fails costs no more than text that passes.
 */
export const LINK_HEADER = /^(?:<[^>]*>)(?:\s*;\s*[^;"\s]+(?:(?<=[^;"\s]=)"[^;"\s]*")?)*$/
