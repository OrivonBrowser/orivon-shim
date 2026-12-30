// What the window part (part.ts) takes from the script it is put before, by the module it would otherwise bring a second
// copy of: the classes and functions of the kernel it extends and calls. The part's build reads each name from here, and
// its test fails where the part imports a module that is neither its own nor listed.

import { arrived, told } from '../../../fs/outside.js'
import { USER } from '../../../user.js'
import { ungzipped } from '../../../worker/gzip-copy.js'
import { STALL_MS } from '../../../wasi-p2/release.js'
import { Filetype } from '../../../wasi/memory.js'
import { ARENA } from '../../arena/layout.js'
import { collectNow } from '../../collect.js'
import { budgetOf } from '../budget.js'
import { live } from '../call.js'
import { Changes } from '../changes.js'
import { holdFile } from '../descriptors.js'
import { E, fail } from '../errno.js'
import { digestOf } from '../programs/prepare.js'
import { mappingsFor } from '../shared/mappings.js'
import { Ancillary } from '../sockets/ancillary.js'
import { lastBytes } from '../sockets/carry.js'
import { fail as failSocket } from '../sockets/errnos.js'
import { familyNet } from '../sockets/family.js'
import { flightsOf } from '../sockets/flights.js'
import { sealedMemoryFile } from '../vfs/anonymous.js'
import { vfsFor } from '../vfs/index.js'
import { MemoryFile } from '../vfs/memory.js'
import { eventPath, mountInMemory } from '../vfs/places.js'
import { Conduit } from '../waiting/conduit.js'
import { IDLE, KernelFile, NONBLOCK, RIGHT } from '../waiting/open-file.js'
import { PipeEnd, pipeEnd } from '../waiting/pipe.js'

export const given = {
  'fs/outside': { arrived, told },
  'user': { USER },
  'wasi-p2/release': { STALL_MS },
  'wasi/memory': { Filetype },
  'wasix/arena/layout': { ARENA },
  'wasix/collect': { collectNow },
  'wasix/kernel/budget': { budgetOf },
  'wasix/kernel/call': { live },
  'wasix/kernel/changes': { Changes },
  'wasix/kernel/descriptors': { holdFile },
  'wasix/kernel/errno': { E, fail },
  'wasix/kernel/programs/prepare': { digestOf },
  'wasix/kernel/shared/mappings': { mappingsFor },
  'wasix/kernel/sockets/ancillary': { Ancillary },
  'wasix/kernel/sockets/carry': { lastBytes },
  'wasix/kernel/sockets/errnos': { fail: failSocket },
  'wasix/kernel/sockets/family': { familyNet },
  'wasix/kernel/sockets/flights': { flightsOf },
  'wasix/kernel/vfs/anonymous': { sealedMemoryFile },
  'wasix/kernel/vfs/index': { vfsFor },
  'wasix/kernel/vfs/memory': { MemoryFile },
  'wasix/kernel/vfs/places': { eventPath, mountInMemory },
  'wasix/kernel/waiting/conduit': { Conduit },
  'wasix/kernel/waiting/open-file': { IDLE, KernelFile, NONBLOCK, RIGHT },
  'wasix/kernel/waiting/pipe': { PipeEnd, pipeEnd },
  'worker/gzip-copy': { ungzipped }
}
