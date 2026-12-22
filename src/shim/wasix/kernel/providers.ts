// What a program starts with that another part of the kernel makes: the folders it sees (the files part registers them)
// and descriptors 0, 1 and 2 (the terminal part may register its own for a program shown in a terminal).

import type { Kernel, OpenFile } from './types.js'

export interface Preopen {
  /** The name `fd_prestat_dir_name` reports. */
  readonly name: string
  readonly file: OpenFile
}

export interface StandardFiles {
  readonly input: OpenFile
  readonly output: OpenFile
  readonly error: OpenFile
}

export const providers: {
  preopens?: (kernel: Kernel, cwd: string) => readonly Preopen[]
  standardFiles?: (kernel: Kernel) => StandardFiles | undefined
} = {}
