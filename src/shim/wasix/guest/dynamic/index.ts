// A program built to load libraries (one with a `dylink.0` section) is instantiated by this part, which gives it the
// memory and table bases it imports.

import type { Link } from '../link.js'
import type { Guest } from '../types.js'

export async function instantiateDynamic (_guest: Guest, _link: Link): Promise<WebAssembly.Instance> {
  throw new Error('this host cannot yet run a program that loads libraries')
}
