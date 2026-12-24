import { ARENA_IMPORT } from '../../arena/layout.js'
import type { Program } from '../types.js'

/** Whether the module was compiled with the arena. */
export const usesArena = (program: Program): boolean => program.info.imports.some((entry) => entry.kind === 'memory' && entry.name === ARENA_IMPORT.name)
