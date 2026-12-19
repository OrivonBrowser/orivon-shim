// `assert.partialDeepStrictEqual`: refuses by name when called, as the module's default export refuses any member it lacks.

import { refusingExport } from '../../generated-refusal.js'
import { nodeModuleRefusal } from '../module-proxy.js'

export const partialDeepStrictEqual = refusingExport('partialDeepStrictEqual', (prop) => nodeModuleRefusal('assert', prop))
