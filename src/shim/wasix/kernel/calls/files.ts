// Files and folders: positions, sizes, times, listings, and every call that takes a path. A program starts with the three
// folders Wasmer gives one, in its order: `/`, `.` (the folder it starts in) and `/` again, which is the one the C library
// takes a path under.

import { providers } from '../providers.js'
import type { CallFamily } from '../types.js'
import { vfsFor } from '../vfs/index.js'
import { fileDescriptorCalls } from './files-fd.js'
import { filePathCalls } from './files-path.js'

providers.preopens = (kernel, cwd) => [['/', '/'], ['.', cwd], ['/', '/']]
  .map(([name, path]) => ({ name: name as string, file: vfsFor(kernel).openDirectory(path as string) }))

export const filesCalls: CallFamily = { ...fileDescriptorCalls, ...filePathCalls }
