// ./launch.ts for WASIX programs alone, with their Worker's script and not the one that runs JavaScript, which is twelve
// times as large: what a page that starts programs of its own and nothing else has in its bundle.

import wasixRuntime from './runtime-wasix.generated.json'
import windowPart from './runtime-wasix-window.generated.json'
// The licence notices of the code inside the packed scripts, which a reader of a bundle must still find.
import './runtime-notices.generated.js'
import { endsWhenOver } from './end-later.js'
import { loaded, type Script, urlOf } from './packed-script.js'

const wasixOnly: Script = { packed: () => [wasixRuntime.packed] }
const windowed: Script = { packed: () => [windowPart.packed, wasixRuntime.packed] }

export const loadChildRuntime = (_wasix: true, window = false): Promise<void> | undefined => loaded(window ? windowed : wasixOnly)

export const createChildWorker = (name: string, _wasix: true, window = false): Worker => endsWhenOver(new Worker(urlOf(window ? windowed : wasixOnly), { type: 'module', name }))
