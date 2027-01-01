# `src/shim/worklet/`: an audio worklet made from text

**What lives here.** `audioWorklet.addModule(URL.createObjectURL(new Blob([code])))` on a Web3site. Orivon serves a site with a
policy that runs no script of a `blob:` address and lets the site's own code evaluate text, so the worklet is given a file of the
site, which evaluates the text where the browser would have run it. Two classic scripts of `dist/` come of it, which a build places
side by side in the site:

| File | What it is |
|---|---|
| `orivon-shim/worklet/page` ([`page-script.ts`](page-script.ts), [`page.ts`](page.ts)) | Runs in the page, ahead of the page's own code. Wraps `URL.createObjectURL`, `URL.revokeObjectURL`, `audioWorklet` and `addModule` |
| `orivon-shim/worklet/run` ([`run.ts`](run.ts), [`evaluate.ts`](evaluate.ts)) | `run.js` beside it, which the worklet loads. Registers one processor; a node made of it evaluates the text it is given |

**What it may depend on.** The module rewriter of [`../polyfills/module-esm-transform.ts`](../polyfills/module-esm-transform.ts), in
`run.js` alone, so that a page carries none of it. No other part of the shim, no `orivon.*`, no Electron API. Durable.

**What an extension could do with it: nothing it could not do before.** A content script shares the page's document and origin, and
none of its objects. A `blob:` is known only where this page's own `createObjectURL` answered it, and only a call of `addModule` in
the page's own realm is acted on, never what the document shows. An extension may load `run.js` in a worklet of its own, where a
text reaches no window, document, network, storage or `orivon`. A `<script>` or an `import()` of a text runs in the page itself,
which is another matter: both stay refused.

**Limits.** What a developer loses, each with what to do:

- A text that imports another module (`import x from '...'`) is refused with an `AbortError` that names it. Put the worklet in a file
  of the site. It can be built: the page would read what the text imports and hand the worklet all of it.
- A page with a policy of its own needs `'unsafe-eval'` in its `script-src`; without it `addModule` rejects and says so.
- A `<script>` given a `blob:` and an `import()` of one do not run. Use a file of the site, or `new Function`.
- A worklet added before `page.js` ran, or in a frame that does not load it, is the browser's to refuse.

**Tests.** [`tests/`](tests/) needs no browser. [`scripts/tests/worklet-text-browser.test.ts`](../../../scripts/tests/worklet-text-browser.test.ts)
runs one page in a real Chromium, with no policy and then under Orivon's with the two scripts, and holds the second to the first;
and a real extension on that page to what is said above. It needs Playwright (`PLAYWRIGHT` names the package) and is left out
without it.
