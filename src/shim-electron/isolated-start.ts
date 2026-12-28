// The first module of the runtime script. In an isolated frame (`isolated-page.ts`) that script is there for its agent
// alone: the agent starts, and the rest of the script, which has no app to run for, is not evaluated. A document of the
// site's that names the agent in its tag is given neither.

import { agentOnly } from './isolated-agent.js'

const view = globalThis as unknown as Window & typeof globalThis
if (agentOnly(view)) {
  // A script ends early only by a throw, and this one is nobody's error: the next `error` event is its own, stopped before any other listener.
  view.addEventListener('error', (event) => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }, { once: true, capture: true })
  throw new Error('This page needs none of the Electron runtime.')
}
