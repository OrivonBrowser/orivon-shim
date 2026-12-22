// Files and folders: positions, sizes, times, listings, and every call that takes a path.

import type { CallFamily } from '../types.js'
import { fileDescriptorCalls } from './files-fd.js'
import { filePathCalls } from './files-path.js'

export const filesCalls: CallFamily = { ...fileDescriptorCalls, ...filePathCalls }
