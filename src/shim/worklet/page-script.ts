// `orivon-shim/worklet/page` (`dist/worklet/page.js`): a classic script a build places ahead of a page's own, for a site whose code
// loads an audio worklet made from text. `run.js` stands beside it.

import { installWorkletText, type WorkletRealm } from './page.js'

const from = (document.currentScript as HTMLScriptElement | null)?.src
if (from !== undefined && from !== '') installWorkletText(globalThis as unknown as WorkletRealm, new URL('run.js', from).href)
