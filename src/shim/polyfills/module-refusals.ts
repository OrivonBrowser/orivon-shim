// What `tty`, `readline` and `http2` answer for a member of Node's module that this shim does not build: the refusal each
// default export names it with, and each generated file of stand-ins (generated/<module>.ts) throws. They live here, not in
// the module, so that the module's namespace holds Node's names alone.

import { refuseShim } from '../errors.js'

export function otherTtyMember (prop: string): Error {
  return refuseShim(`tty.${prop}`, 'not-applicable',
    `tty.${prop} needs a terminal, and an app has none: tty.isatty() is false for every descriptor, and process.stdout is a plain stream`)
}

export function otherReadlineMember (prop: string): Error {
  return refuseShim(`readline.${prop}`, 'unimplemented',
    `readline.${prop} is not built: an app has no terminal to read lines from or draw a prompt on, and no consumer has needed ` +
    'readline over an ordinary stream yet. See docs/planning/compatibility-matrix.md Table 3.')
}

export function otherHttp2Member (prop: string): Error {
  return refuseShim(`http2.${prop}`, 'not-built',
    `http2.${prop} is not built: there is no HTTP/2 session over orivon.net, only http and https over HTTP/1.1. See docs/planning/compatibility-matrix.md Table 3.`)
}
