// node:net's isIP/isIPv4/isIPv6, needed for reasons unrelated to sockets --
// see this file's callers. k-rpc-socket (underneath bittorrent-dht) calls
// isIP(peer.host) before every query to decide whether a peer address needs
// a DNS lookup first; net/dgram-socket.ts calls it to pick a Datagram's
// `family` field for orivon.net.udpBind's contract. Both need the same
// answer, so this is the one place that computes it (Rule 3).
//
// The two patterns are Node's own (`lib/internal/net.js`), so an address Node
// refuses (`01.1.1.1`) is refused here and a form Node accepts
// (`1:2:3:4:5:6:1.2.3.4`, a zone after any address) is accepted. Like Node's, a
// non-string is read as the text it converts to (`isIP({ toString })`).

// IPv4 segment: 0 to 255, no leading zero.
const V4_SEGMENT = '(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])'
const V4_TEXT = `(?:${V4_SEGMENT}\\.){3}${V4_SEGMENT}`
const IPV4_PATTERN = new RegExp(`^${V4_TEXT}$`)

// IPv6 segment: one to four hex digits. The eight alternatives are the places a `::` can stand, each with an
// optional IPv4 tail, and the whole may end in a `%zone`.
const V6_SEGMENT = '(?:[0-9a-fA-F]{1,4})'
const IPV6_PATTERN = new RegExp('^(?:' +
  `(?:${V6_SEGMENT}:){7}(?:${V6_SEGMENT}|:)|` +
  `(?:${V6_SEGMENT}:){6}(?:${V4_TEXT}|:${V6_SEGMENT}|:)|` +
  `(?:${V6_SEGMENT}:){5}(?::${V4_TEXT}|(?::${V6_SEGMENT}){1,2}|:)|` +
  `(?:${V6_SEGMENT}:){4}(?:(?::${V6_SEGMENT}){0,1}:${V4_TEXT}|(?::${V6_SEGMENT}){1,3}|:)|` +
  `(?:${V6_SEGMENT}:){3}(?:(?::${V6_SEGMENT}){0,2}:${V4_TEXT}|(?::${V6_SEGMENT}){1,4}|:)|` +
  `(?:${V6_SEGMENT}:){2}(?:(?::${V6_SEGMENT}){0,3}:${V4_TEXT}|(?::${V6_SEGMENT}){1,5}|:)|` +
  `(?:${V6_SEGMENT}:){1}(?:(?::${V6_SEGMENT}){0,4}:${V4_TEXT}|(?::${V6_SEGMENT}){1,6}|:)|` +
  `(?::(?:(?::${V6_SEGMENT}){0,5}:${V4_TEXT}|(?::${V6_SEGMENT}){1,7}|:))` +
')(?:%[0-9a-zA-Z-.:]{1,})?$')

export function isIPv4 (input: string): boolean {
  return IPV4_PATTERN.test(input)
}

export function isIPv6 (input: string): boolean {
  return IPV6_PATTERN.test(input)
}

/** Matches node:net's isIP: 4, 6, or 0 for neither -- a hostname needs a lookup. */
export function isIP (input: string): 0 | 4 | 6 {
  if (isIPv4(input)) return 4
  if (isIPv6(input)) return 6
  return 0
}
