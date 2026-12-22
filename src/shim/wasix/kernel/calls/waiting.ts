// Waiting on many things at once: poll and epoll.

import type { CallFamily } from '../types.js'

export const waitingCalls: CallFamily = {}
