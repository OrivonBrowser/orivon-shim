// A bundle imports this before the module that reads or removes something past the page's synchronous cap at its very
// start: the top-level await lets the helper (sync-agent.ts) start, which needs a turn of the event loop.
import { syncAgentReady } from './sync-agent.js'

await syncAgentReady()
