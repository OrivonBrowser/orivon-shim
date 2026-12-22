// The ciphers OpenSSL compiles for x64 only: the page serves them on every machine, and the Node of another processor (an
// ARM Mac's) has none of them to be held to. Empty on x64, so nothing is left out there.

export const ABSENT_HERE: readonly string[] = process.arch === 'x64'
  ? []
  : ['aes-128-cbc-hmac-sha1', 'aes-128-cbc-hmac-sha256', 'aes-256-cbc-hmac-sha1', 'aes-256-cbc-hmac-sha256']
