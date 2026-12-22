// Files and folders: positions, sizes, times, listings, and every call that takes a path. A program starts with two
// folders open, which name the same files: `/`, and the virtual root the site's own code writes its paths under.

import { VIRTUAL_ROOT } from '../../../virtual-root.js'
import { providers } from '../providers.js'
import type { CallFamily } from '../types.js'
import { vfsFor } from '../vfs/index.js'
import { fileDescriptorCalls } from './files-fd.js'
import { filePathCalls } from './files-path.js'

providers.preopens = (kernel) => ['/', VIRTUAL_ROOT].map((name) => ({ name, file: vfsFor(kernel).openDirectory(name) }))

export const filesCalls: CallFamily = { ...fileDescriptorCalls, ...filePathCalls }
