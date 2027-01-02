# `src/shim-electron/`: the `electron` module compatibility package

**What lives here.** Electron's `electron` module, rebuilt on `orivon.*` and on the page itself, so a ported app's
`require('electron')` resolves instead of failing to load: `app`, `BrowserWindow` and `webContents`, `ipcMain` and
`ipcRenderer`, `contextBridge`, `dialog`, `shell`, `clipboard`, `safeStorage`, `desktopCapturer`, `powerSaveBlocker`,
`session`, `protocol`, `net`, `Menu`, `Tray`, `nativeTheme`, `screen`, `webFrame`, `utilityProcess` and the remote
module; the boot a built Electron app's pages start with (`boot.ts`); and the identity script of a page that imports
`electron` with no main. What each member does here is a row of [`support-rows.ts`](support-rows.ts), from which
[`support.json`](../shim/support.json) is written. The module has every export name of Electron: one no file here
builds can be imported and passed around, and refuses as `'unimplemented'` when it is used (`runtime.ts`). Beside
them it has `getOrivon` ([`get-orivon.ts`](get-orivon.ts)), the page's `window.orivon`, and `ElectronShimError`.

`extensions/` is `session.extensions`: the Chrome extensions of the app's own files, whose content scripts run in the app's pages,
whose background runs in a hidden frame and whose pages are written into a frame. The app's extensions only: the browser's own are
the person's.

It is the second of the matrix's adapter families, a sibling of [`src/shim/`](../shim/README.md)
(the Node stdlib family), not part of it. `src/shim/` imports a few files of this folder directly, and the reverse
must not happen:

- `unimplemented.ts` (`refusingProxy`, A135, A160), and `picked-paths.ts`, the table of stand-in paths `dialog` fills
  and `src/shim/fs/` reads. `picked-case.ts`, which refuses a write that would change the file of another case of its name. `picked-places.ts`, which picked folders are one place on the disk, found out before a write between two. `picked-sync.ts`, what `src/shim/fs/sync-target.ts` serves a synchronous call on a picked path from.
- `bundler/shared-runtime.ts`, the one script a built Electron app's pages share, imports `runtime.ts`, `factories.ts`
  and `seams.ts` to compose the runtime and hand it the Node built-ins, and gives `utility-process.ts` the launch that
  starts a utility process. Its first module, `bundler/frame-globals.ts`, reads `hidden-frame.ts` (`tabOf`) and
  `seams.ts` to know the frame of a hidden window, and `realm-crossing.ts` to give it the tab's `orivon`.
- `child-process/utility.ts` and `utility-runtime.ts`, that launch and the half of a utility process that runs in its
  Worker, import `utility-process.ts`, `ipc.ts` (`MessagePortMain`), `emitter.ts` and `unimplemented.ts`.

**What it depends on.** [`src/contracts/`](../contracts/) (types only), the `window.orivon`
global the preload installs before app code runs, and the packages `fast-png`, `jpeg-js`, `buffer` and `acorn`.

**What it must never import.** `electron`: this package *is* its replacement, and must never load
a native Electron binding (`npm run check:natives`). Orivon's `src/broker/`: it runs entirely in the sandbox. `src/shim/`
(but for its leaf modules `virtual-root.ts`, `other-site.ts`, `fs/case-names.ts` and `fs/host-system.ts`)
or Orivon's `src/preload/`: nothing else here needs either; if something does, raise it as a design question.

**The alias.** The `electron` alias entry lives in [`src/shim/module-map.ts`](../shim/module-map.ts).

## How the parts fit

[`seams.ts`](seams.ts) declares the parts the runtime behind `electron` is made of: the page host (what holds the page
of a built Electron app until its first window loads), the IPC bus, the app core and the window model. It re-exports
the three files that declare the rest by what they describe: `runtime-seam.ts` (what a part's factory is given, and
the two globals), `ipc-seam.ts` (the bus) and `window-seam.ts` (the windows and their `webContents`). For each part it
holds the type of the part and of the single argument its factory takes, names the file the part lives in, and says
in the comment on each member what the part does and in which order: what runs at once and what in a later task, what
is queued and until when. A fake written from those comments behaves as the real part does.

**One file per part, and no part imports another part's file.** A part imports `seams.ts`, the leaves every part shares
(`emitter.ts`, `errors.ts`, `unimplemented.ts`, `boot-contract.ts`, `realm-mark.ts`) and `src/contracts/`; what it needs from a neighbour
it takes through its factory's argument. `factories.ts` is the one file that imports the parts: it lists the real
ones, and every file that adds exports to `electron`, as `REAL_FACTORIES`. `runtime.ts` composes a realm's runtime from
the factories it is passed, so a test passes fakes. A file that only adds exports to `electron` (a `Menu`, a `dialog`)
exports one function: a `ModuleFactory` of `seams.ts`, or a function of what it needs, which `factories.ts` wraps into
one.

**A realm gets its runtime one of two ways.** In a built Electron app every page starts with `boot.ts` (it defines
`globalThis.__orivonElectronBoot`, and `boot-contract.ts` is the config a build hands it), and the script the app's
pages share, `src/shim/bundler/shared-runtime.ts`, composes the runtime from the env the boot leaves at
`globalThis.__orivonElectron`. A page that only imports `electron` has no boot: `index.ts` starts the runtime itself
(`start-page-runtime.ts`) over a page host that holds nothing, loads the app and makes it ready, there being no main to
wait for. Both start from `REAL_FACTORIES`, so the two hold the same `electron`.

**The Electron identity (`identity.ts`)** is what an app reads at module top to know it runs in Electron:
`process.versions.electron` and `.chrome`, `process.type`, an `Electron/` token in `navigator.userAgent`. In a page
with a boot, the boot sets them from `BootConfig.identity` before the runtime script; main's own `process` inherits
the versions and answers `type` `'browser'` (`runtime.ts`). A page that only imports `electron` starts with the
identity script instead (`identity-script.ts`, `orivon-shim/electron/identity`), which reads its versions off its
own tag (`IdentityScriptAttributes` of `boot-contract.ts`). Only what the page reads changes: the `User-Agent` header
a server receives is the browser's own. A tab with no `process` yet (its site not granted its permissions) gets the
user agent token alone.

**The boot holds the page for the site's private folder only when the app needs it before its main runs.** A page with no
`window.orivon`, or with no `process` yet (its site not granted its permissions), stays held under one line, and the reload
that follows the grant starts it over. So does a page whose app has files packed for it (`BootConfig.files`) or whose
manifest declares `fs`, until the site holds the `fs` permission: main may read those at its first line. An app that packed
none and declares no `fs` starts as soon as the page has its process, so it asks the person for no folder; a call of its code
that needs one is refused as any call without its permission is. A manifest the boot cannot read counts as declaring `fs`.

**An Electron object that has events is an `EventEmitter` of `emitter.ts`**, this folder's own, which behaves as
Node's does: listeners run at once and in order, and one that throws stops the rest and the error leaves `emit`.

**A program the app starts first is started while the page loads (`program-step.ts`).** `BootConfig.early` says the start:
the program, its arguments as far as they are known, its environment, folder, pipes and files, each file with its SHA-256.
After the identity and before the runtime script, a cross-origin isolated page that is no hidden frame makes the Worker the
program will run in (`early.kernel`), since a Worker's script comes through the thread of the page that makes it, and the
runtime script's evaluation holds that thread. Once the runtime script has arrived the Worker is told the program, reads it
and its files, checks them, compiles the program and starts it up to where it would read its command line. The facts are on
the env (`EarlyFacts`, `RuntimeEnv.early`); a `spawn` with `inPage` that says the same takes the Worker
([`../shim/child-process/README.md`](../shim/child-process/README.md)), any other starts anew, and a Worker nobody took is
ended after a minute. Nothing is asked of the site to decide whether to start.

**`require.resolve` answers a file of the source tree, for a module that knows its folder (`require.ts`).** The runtime's
`resolveFrom(folder)` is the resolver of a module that stands in `folder`: a bundled module's `require.resolve` asks it for a path
the bundle does not hold ([`../shim/bundler/README.md`](../shim/bundler/README.md)), and the page's own `require.resolve` is the same with no folder.
A built-in answers the name it was asked for. A relative or absolute path answers the absolute path of the file it names,
after Node's suffixes (`.js`, `.json`, `.node`, a folder's index), and only for a file the page can name: a file of the
boot config's `sources` (the page's files hold none), or one the page's `fs` finds (a file the app
packed, asked through the synchronous channel and `false` where there is none). A path nothing is at is `MODULE_NOT_FOUND`,
never an answer; so is a package name, which a tab has no `node_modules` to search, and a relative path asked with no folder.

**The files an app reads from its own folder are packed by the build and written by the boot.** `boot-contract.ts`
declares the format, an index and parts of at most 32 MiB, and holds the index's parser, so a build tool and the boot
read one declaration. `install-files.ts` is the boot's step for them. After the runtime script and before main, it
fetches the index and the parts that hold a file it has to write, and writes each file under the app path through
`fs.promises`, which it asks the runtime for as a bundle asks for a built-in, with a bound on the writes in flight. It
writes only what changed since the set it wrote before, removes what that set had and this one has not, and writes the
stamp last, so a run that stops starts again.

**A utility process runs in a Worker of the page (`utility-process.ts`).** `utilityProcess.fork` finds the bundle the
build made of a file `orivon.json` lists, and a launch starts a Worker that runs it with Node's `process` and
`process.parentPort`. This folder holds the page's half: the arguments as Electron reads them, the object `fork`
answers, and the rule by which a path names a listed file. The launch and the Worker's half are in
`src/shim/child-process/`, because they run the Node layer, which this folder cannot import; the runtime script
(`src/shim/bundler/shared-runtime.ts`) registers the launch as it composes the runtime (`registerUtilityLaunch`).

**A window after the first is painted inside the tab, with a runtime of its own.** The tab is the first window. A later
one loads any page the build lists, the first window's among them, and `hidden-frame.ts` adds that page to the tab's
document as an `<iframe>` that is laid out and, until the window is shown, never painted. The boot in the frame finds the
runtime of the tab through `parent` before it starts anything, so main never runs twice: two windows of one page are two
copies of the page over one main. A page of the app that `window.open` or a `_blank` link asks for is such a window too
(`window-open.ts`), where a browser's own tab would start main again. As in Electron, where each window is a renderer with a Node environment of its own, the boot in
the frame's page loads the runtime script there: its first module (`src/shim/bundler/frame-globals.ts`) gives the frame
Node's globals of its own (`process`, whose `env` begins as a copy of the tab's, `Buffer`, the timer functions
(`setTimeout`, `setInterval`, `setImmediate` and their clear functions), and `global`, the frame's window) and the tab's `orivon`, and the runtime it composes there answers
built-ins evaluated in the frame. So an array, a plain object, a promise, bytes or an error a module hands the page is
the page's own, and a module's state (its open files, sockets and listeners) is the window's. What stays one per tab
is what the browser gives per tab: the origin and its grants, so a socket the frame opens is the site's, and the
frame's `window.orivon` is the tab's, reached through the crossing below. The frame's runtime is seated by the tab's
(`RuntimeApi.adopt`), and its `electron` is over the same app: its `ipcRenderer`, its `contextBridge`,
`getCurrentWindow()` and `getCurrentWebContents()` are the frame's, and every other member is the tab's. Nothing of
the tab's realm is shared by reference: a message between the two is copied as Electron's IPC copies it (below), from
the sender's own values, since the sends of the frame's `ipcRenderer` are handed what the page passes them as it is,
and what the frame reaches of `orivon` and of the tab's `electron` passes through the crossing of the two
realms (`realm-crossing.ts`), as `@electron/remote` reaches main's objects: data is copied into the receiver's
classes (bytes and errors among them, an error with its `code` and other own properties), a promise is the
receiver's, a stream carries its chunks across, an `AbortSignal` is a signal of the receiver's that aborts when the
original does (the browser takes a call's `signal` by its own realm's class, so a stand-in of one is refused), and a
function or another object is a stand-in of the receiver's realm whose calls reach the original, each argument and
answer crossing in turn.

**A window made at a click is a window of the system (`window-system.ts`).** Where the browser can open one, a later
window that would be painted over the tab is asked for with `window.open` instead, during the click or key press that
made it, and its page stands there. A window made with `show: false` is one only where `ready-to-show` is listened for
before its page is loaded: otherwise nothing says it is ever to be seen. It is the same seat (`tab-page.ts`): the page boots, finds the tab's runtime
through `opener` (`tabOf`, which the tab must expect it for), and joins by `adopt`, matched by its window as a frame is
by its element. A page sizes, moves, focuses and closes such a window and no more, so what a window cannot do there
brings its page back into a frame, to be painted from then on for this site (kept under the partitions' prefix in
`localStorage`): `hide`, a `close` the app prevents for a page the browser does not ask about, and a view or a `<webview>`,
which are drawn in the tab. The person's close is heard in the page's `beforeunload`, after `navigate` has told a navigation from it
(`hearUnload`), so a prevented `close` has the browser ask while the page is still there; a close the app or the tab
makes keeps the page's `beforeunload` out (`silenceUnload`). A refused window is painted, and none is asked for again until the tab is loaded anew.
Nothing tells a page that the browser has this: `orivon.app.openDevTools` came in the same release and stands for it.
The tab looks at the window every 250 ms for a close or a move; the page of a window whose tab's runtime is gone closes
itself.

**What is painted (`base-window.ts`, `window-stack.ts`, `window-frame.ts`).** A later window is painted while it is
shown, inside the tab and never as a tab of the browser's: a tab cannot be sized, placed, hidden or stacked, and
`window.open` needs a click. Its chrome is a box of its own under the page's frame, since moving an `iframe` reloads it:
the frame stays where it was made, `frame-box.ts` places it, and stacking is `z-index` alone, a band for each window
(chrome, page, then its views), above the first window's views. `window-stack.ts` holds the geometry, the order, the
focus, `parent` and `modal`, and what a pointer does; a window with `show: false` that is never shown is painted
nowhere and takes no pointer. A window whose first address is refused is not painted either: it has no page to show.
Bounds are the window's without its title bar, which stands above them.

**What the shim draws over a painted window lies where it stands (`WindowPlaces` of `browser-window.ts`).** One menu bar is up
at a time, that of the window with the focus, in the tab's page layer at the top of that window's page (`menu-host.ts`), so its
menus may be larger than the window; `popup` counts its point from the window it is given. A message box given a painted window is
a modal of that window's own document, which holds that page and no other. The first window loses the focus to a painted one
(`tabFocusMoved`).

**The first window closing leaves the tab to the others (`first-window.ts`).** A tab cannot close, and main runs in its
document, so the first window's page is hidden and made inert under its own background colour, its scripts still
running; what that page then sends main is dropped, as its process is gone in Electron. The other windows stay, the
highest taking the focus, and the first window's children go at `close()` and stay at `destroy()`, as Electron does on
Linux. A window the app gave no size or place fills the tab, as a maximised one, where the person has not seen it yet or
the closed one was a splash screen with no frame, and so does a window opened while there is no other. With none left,
the tab says the app closed its window until another is opened.

**The first window's page is the tab's, or a frame over it (`tab-page.ts`, `shown-page.ts`, `window-load.ts`).** With one
page, main and the page share the tab's document. Where the build lists more than one page that is not hidden, sets
`pageFrames`, or the first load asks for another page, main keeps the tab's realm with no page and each page of the
window runs in a full-tab frame of the site, joined through `adopt`, with a runtime of its own as a later window's has.
A load or a navigation of the page's own replaces the frame's document: what the gone page listened with on
`ipcRenderer` is dropped, and `webContents` fires the load events again. `tab-mirror.ts` carries the frame's title,
icon, hash and focus to the tab, `frame-box.ts` lays the element out and zooms it, and another site's page is a
`<webview>` under `web.embed`, with no preload and no Node (`shown-page.ts`). What only a browser shows (navigation of
the element, layout, focus, history) is not in the unit tests.

**A frame of another site in the tab's page (`site-frames.ts`).** The site's policy frames no other site. Where
`web.embed` covers a frame's origin, the frame stays in the document, not displayed, with a `<webview>` of its address
beside it. No observer exists until a first frame is there, which its `load` tells: a blocked frame loads too.

**Which address goes which way (`answer-source.ts`).** A document has the Web3site's origin, and with it the app, its
`orivon`, its storage and the preload's bridge, only where its bytes are the app's own and the app serves them under a
scheme of its own. One whose bytes came from another site, one a handler of `http` or `https` makes, and one of a `data:`
address never has. The shim's client marks each answer it gets from another site and the stream of its body, so a handler
that gives one back is known; one that reads the text and answers a text of its own has made the app's document, as in Electron.

| Address | In a window | In an `<iframe>` of a page |
|---|---|---|
| a page the build lists, or another file of the site | the app's document | the browser's own frame |
| a scheme of the app, the handler's own answer | the app's document, with the preload (`served-page.ts`) | a `blob:` of the app's origin where the frame's scheme and host are the page's own, else a sandboxed frame |
| a scheme of the app, answered with another site's bytes or a redirect to it | that site's page in a `<webview>`, under the `web.embed` grant | a sandboxed frame |
| `http` or `https` with no handler, a `webRequest` listener or none | that site's page in a `<webview>`, under the grant | the browser's own frame; a listener may cancel or redirect it and hears no more |
| `http` or `https` with a handler that makes the page | an isolated frame | a sandboxed frame |
| `http` or `https` with a handler that gives back the site's answer | that site's page in a `<webview>`, under the grant | the browser's own frame |
| `data:` | an isolated frame | the browser's own frame, whose origin is `null` |
| `about:blank` | an empty document of the app's | the browser's own frame |
| one the page gives `window.open` | the app's `setWindowOpenHandler`, else a tab of the browser; for a page that is not the app's own, only at `http`, `https` and `mailto`, with no way back (`openOutside`) | |

The browser gives the tab of an installed app its `<webview>` at the first `readystatechange` that does not read `loading`,
so the hold of the tab's page tells that event again when it ends (`page-hold.ts`), and the window waits for it. In a tab
with no `<webview>`, the load is refused by name.

A redirect a handler answers is followed as Chromium follows one: never to `data:`, `blob:` or, from another scheme,
`file:` (unless a handler of the app's serves that scheme), and what it leads to is judged by the address it went to.

A server's answer keeps its site as a `Response`, its clones and bodies included, and as the Node stream `net.request` or
`http` answers with, through every `pipe`; a server on loopback is taken for the app's own there.

A handler's `Content-Security-Policy` header, which no browser applies to what the shim writes, is kept with its document
(`page-policy.ts`): with its `<meta>` policies it says which scripts the shim runs, by hash, nonce, `'unsafe-inline'` and
source list, and its `sandbox` keeps a window's document apart, or narrows a frame's. Its other directives are not
applied, and `'unsafe-eval'` is the browser's to hold, from the site's policy and a `<meta>`.

In a window painted in a frame, `_top` and `_parent` on a link, a form or `window.open` mean the window, as in Electron,
and not the tab (`top-targets.ts`); what a script writes to `top.location` is the browser's and reaches the tab.

No address of the site's origin ever holds another site's document, since whatever opened that address outside its frame would
have the origin: a sandboxed frame is given a `data:` address, an isolated frame its `srcdoc`, and an element that asked for
a picture or a script a `blob:` of a type that is no document (`givenApart`).

A sandboxed frame is the page's own `<iframe>` with a `sandbox` that never holds `allow-same-origin` or a word that lets the
document out of its frame, whatever the page writes there (`scheme-elements.ts`). A `blob:` or `data:` document in an
`<iframe>` has the policy of the site, so none of its inline scripts run. An isolated frame (`isolated-page.ts`) is such a frame that the window's `webContents`
drives: the first script of its document is the runtime script, whose first module (`isolated-start.ts`) starts an agent
and evaluates nothing else. The agent starts only in a document with an origin of its own:
a document of the site's that writes its tag, a framed or blank one, has none of its scripts evaluated. The agent runs the page's scripts and main's `executeJavaScript`, and tells the tab the title,
the loads, the windows, links and forms the page asks for, and its requests, all over one `MessagePort`. A form the
page's own `form-action` does not list is not sent. The tab holds each request to the document's `connect-src` (else
`default-src`), of its header and its `<meta>` elements, and gives the text of a script the app's handler serves only
for one the document was written with, one of its own origin or one that allows its origin. The agent runs the page's
`on...` attributes (`isolated-handlers.ts`), which the site's policy refuses, and gives the code it runs a `location` of its
own (`isolated-location.ts`), so that what a script writes there reaches the tab. The tab takes that port
only with the key it wrote into the document, so a page the frame goes to by itself gets none. In a window whose
`webPreferences` give the page Node (`nodeIntegration: true`, `contextIsolation: false`, no sandbox), a `data:` page has
Node's globals and the modules that need nothing of an origin (`src/shim/bundler/isolated-node.ts`, which the runtime
script registers; `process.env` is a copy of the tab's), and its `require('electron')` answers `ipcRenderer` alone over the
same port (`isolated-ipc.ts`): the window's end of the bus hands the page what main sends (`IpcSide.relay`) and hears what
it sends as that window's own. Files, storage and the network have no origin to work in there, and those modules refuse by
name. Any other window's page has no `require` or `process`, and the tab does not hear such a message from it.
`webContents.sendInputEvent` sends its event over the port and the page makes it (`input-events.ts`). A site served from
`127.0.0.1` shows the page without its agent: Chromium keeps a frame of no origin from that address. An `<embed>` cannot be
sandboxed, so another site's document in one fails; a picture, a video or a PDF is given as it is.

What such a page posts to a window in its reach is heard by nobody (`apart-messages.ts`): the first listener of the tab, of
each window and each view, and of the frames those have, stops a message whose sender is in an isolated frame, by its chain
of windows. A frame that a page of the app's has itself is reached once it has loaded, so a listener its scripts add before
that hears such a message. A
message from a document of another origin that one window frames is heard in that window alone. The page's greeting alone goes on, to the frame that waits for it. A page may write on its port by hand, so
`isolated-page.ts` checks each command as if no agent had: it opens only the web, never takes its window to `data:`, which
only `loadURL` does, and a press in it focuses its window only where the tab sees one too. A request of such a page
that a form could not send asks another origin first, the app's own handler too (`cors-preflight.ts`). No request the
shim sends for an app goes to a port every browser refuses (`bad-ports.ts`).
A download such a page makes, and the pointer lock it takes after a click, are the browser's own: the app's
`will-download` listener and permission handlers are not asked about them.

**A view's page runs in a frame of the tab too (`web-contents-view.ts`, `view-frame.ts`).** `View` and
`WebContentsView` are the window model's: a view's `webContents` is a `webContents` as a window's is, numbered after
the windows' and in the session its `webPreferences` name, and a window's `contentView` is a `WebContentsView` over the
window's own `webContents`. A view's first load opens its frame, and a later one, or a link of a page
that has an origin of its own, puts another frame in its place, but for a listed page, which a load moves by its history. A page the build lists loads there with its boot and
joins through `adopt`, as a later window's does, with a runtime of its own; `about:blank` is the frame's empty document;
a `data:` address of HTML is a frame with an origin of its own (below), with `baseURLForDataURL` as its `<base>`, which main
scripts as Electron's main scripts any view. Where the document is empty and its base is the root of another https
origin the site holds `web.contexts` for, it is a context of `orivon.web` in place of a frame (`context-page.ts`). A page of another site is a `<webview>` under `web.embed`
(`shown-page.ts`), and any other address is refused by name. A page with no boot has no Node, as a
sandboxed view has none; before any of it runs the window model hands it to `openToOtherOrigins` with the origin the page
has in Electron (`null`, or the origin of `baseURLForDataURL`), so its `fetch` and `XMLHttpRequest` reach other
origins through the shim's client in the view's session, with its cookies and hooks, and read another origin's answer
only where CORS allows that origin, unless the view was made with `webSecurity: false`. A view added, through its
parents, to the first window's content view and visible with every view above it is drawn over the tab's page at its
bounds and takes the pointer; any other view is laid out at its bounds and never painted. `webContents.close()`
takes a view's frame away and destroys its `webContents`. Of the DevTools protocol, which is the browser's, a view's
`webContents.debugger` carries out `Emulation.setDeviceMetricsOverride` (the frame's size) and its clear, and refuses
every other command by name (`web-contents-debugger.ts`).

**A page's `<webview>` (`webview-tag.ts`, `webview-guests.ts`, `webview-box.ts`, `webview-events.ts`).** One in a shadow tree is taken as one in the document is, the tree watched as `attachShadow` makes it (a closed tree the parser declared is out of reach). The browser defines the
element in the tab's top document and nowhere else. In a page shown in a frame, of a window or a view whose
`webPreferences` say `webviewTag: true`, the page's own element is given Electron's members, and its guest is a page of the
tab laid over it: another site's in the browser's `<webview>` under `web.embed`, a page of the app's own in a frame, a
`data:` address apart, each through the seat a window's page has (`tab-page.ts`). At every frame the guest takes the
element's box, its scrolling ancestors' clip, its opacity and `pointer-events`, and is cut out where the page draws
something over it, at 25 points of the element; it is stacked over its page, under the window's views and every window
above. Main is asked first (`will-attach-webview`), and has the guest's `webContents` from `did-attach-webview` on.
In the tab's own page the browser's element stays the one that shows another site, and any other guest is laid over it as
above. There an element is kept from the browser from the moment a script makes it until main has agreed: its `partition`
is one with no name, with which Electron makes no guest, and the page reads what it gave. One that `innerHTML` puts in the
document has begun by then, and begins again. A guest's page has no `orivon` and nothing of Node, which its preload has,
unless its preferences give it Node (`RuntimeGlobal.bare`). A page of the app's own runs the guest's preload and not the
window's; `ipcRenderer.sendToHost` reaches the element through the guest's `webContents`.

**Saving, copying, printing, dragging and ending a page.** `savePage` is `save-page.ts` (`save-mhtml.ts` writes
MHTML); it and the pictures of `copyImageAt` (`picture-at.ts`) read addresses through `page-read.ts`. `print` puts its
options on the page as a print style for one job (`print-page.ts`). `capturePage`, the frame subscription, the `paint`
of an offscreen window and `printToPDF` are `contents-pictures.ts`. A page reads no pixels of itself, so the document is
copied into an SVG image with its own style sheets (`page-picture-copy.ts`, `page-picture-style.ts`: the browser that
lays the copy out is the one that laid out the page; a drawing a `<use>` names in another file comes only from the page's
own origin, with no style sheet, script or outside address of its own) and drawn on a canvas (`page-picture.ts`); a frame is drawn when
the page changed (`frame-subscription.ts`). The copy is made where the page is (`page-copy.ts`, `print-paper.ts`): here for a
page of the app's own, and by its agent for one with an origin of its own, which answers the text over its port and reads
what it draws as that page may (`picture-source.ts`). The tab takes that text for foreign: it draws it as an image, at the
size it knows the frame to have, and lays it out for paper in a frame with no address, no script and nothing that loads.
The frame of the app's own copy has a `blob:` address and no script, and its `csp` attribute lets nothing load but the
`data:` pictures and fonts the copy holds. What an answer says of a resource's type is written into the copy only where it
is a media type, and the places the bytes are put are named by a word made for that copy.
For paper the copy is laid out in a hidden frame (`print-pdf.ts`), cut into
pages (`print-breaks.ts`) and written with its words as invisible text (`pdf-writer.ts`). `startDrag` fills the drag the browser is making
(`start-drag.ts`), so a message sent during a `dragstart` reaches main at once (`ipc.ts`). `clone`, the crash and
device emulation are `contents-life.ts` and `device-emulation.ts`.

**Quitting, a second tab, and the first window's events (`app-quit.ts`, `instance-lock.ts`, `quit-screen.ts`,
`tab-window-events.ts`).** `app` and the window model drive these: the app core keeps the windows it is told of,
`windowClosed` is called as one is destroyed, and the tab's events are read only while somebody listens. A tab cannot
close itself, so the end of a quit reloads it with a word in `sessionStorage`, and the boot draws the screen instead of
starting the app: nothing of the app runs behind it. The instance is the tab that holds a Web Lock of the origin, asked
for by `load()` so that `requestSingleInstanceLock` can answer at once.

A destroyed window and its `webContents` refuse their methods (`destroyed.ts`): `isDestroyed()` answers `true`,
they stay emitters, and any other method throws `TypeError: Object has been destroyed`.

What runs as a page goes is bounded by the browser: a reload or a navigation that unloads the page runs `beforeunload`
and `pagehide`, and a synchronous write made there reaches the disk. The whole app goes with the page, so `beforeunload` asks
in the order of a quit, `before-quit` and then each window's `close`: an app that hides to its tray on `close` is not left
with a question at every reload. A tab, window or browser the person closes runs
only `visibilitychange`, from which a synchronous call never arrives and only `localStorage` is kept, so no quit event
fires there.

`close()` and `app.quit()` unload nothing, so the window's page is asked with a `BeforeUnloadEvent` of the shim's own
(`unload-ask.ts`), which the shim's own `beforeunload` listeners pass over. A load asked while one is under way ends
it (`window-load.ts`). A page of another site tells of its moves through its element (`shown-events.ts`). In main,
`process.exit` goes to `app.exit` (`process-exit.ts`).

**`support-rows.ts` holds, as rows, what a member of `electron` does here** where that is not simply the real thing,
one file for each export in `support-rows/<export>.ts`, joined in the order of `support.json` by `support-rows.ts`,
with `support-row.ts` for the shape of a row and `support-rows/shared.ts` for sentences two exports share. The rows are the source of the `electron.*` modules of [`support.json`](../shim/support.json).

**What the shim itself draws goes in one layer (`page-layer.ts`)**, a leaf any part may use: see Design notes, "page
layer".

**Smaller parts, by what they serve** (each file's header says what it does):

- Windows and views: `browser-view.ts`, `window-members.ts`, `window-properties.ts`, `full-screen.ts`, `page-seat.ts`, `contents-picture-options.ts`.
- `webContents` and frames: `contents-members.ts`, `contents-properties.ts`, `web-contents-events.ts`, `navigation-history.ts`, `edit-commands.ts`, `find-in-page.ts`, `input-events.ts`, `insert-css.ts`, `page-audio.ts`, `page-frames.ts`, `frame-ids.ts`, `web-frame.ts`, `web-frame-main.ts`, `js-call-stack.ts`, `net-emulation.ts`, `held-script.ts`, `isolated-agent.ts`, `isolated-channel.ts`, `document-starting.ts`, `error-overlay.ts`.
- `app`, `session` and the system: `app-session-members.ts`, `session-preloads.ts`, `preload-file.ts`, `protocol-source.ts`, `resolve-host.ts`, `downloads-watch.ts`, `spell-words.ts`, `gpu-info.ts`, `resource-usage.ts`, `native-theme.ts`, `platform-exports.ts`, `beep.ts`, `clipboard-item.ts`, `desktop-capturer.ts`, `context-bridge.ts`, `web-utils.ts`.
- `cdp/` answers `webContents.debugger`'s protocol calls, `extensions/` runs `session.loadExtension`, `support-rows/`
  holds the `electron` rows of `support.json`, and `generated/` the export names and refusal stand-ins.

**What Electron does where its type file does not say is measured, and committed.** Each case of `tests/facts/*.cjs`
runs in a real Electron (`scripts/record-electron-facts.ts`) and its answer is kept in `scripts/data/electron-facts.json`,
which a test of the shim reads.

**Tests.** `tests/support/seam-fakes.ts` holds a fake of each part; a part's own test passes its neighbours' fakes where
the real ones would go. `tests/seams.test.ts` composes the fakes and runs one app start through them, so the order
`seams.ts` states is the order a test sees. `tests/support/real-page.ts` starts the runtime of a page with no boot over
the real parts, in a realm the test builds; a test of what `electron` answers as a whole goes through it.

## A session's proxy

`session.setProxy` sends the shim's own requests through the app's proxy; the browser's own never take it. The command line's proxy switches give every
session the same proxy as it starts.

| File | What it holds |
|---|---|
| `proxy-rules.ts` | `proxyRules`, `proxyBypassRules`, the modes, the PAC strings, as Chromium reads them |
| `proxy-connect.ts` | A connection through SOCKS 4, SOCKS 5 and HTTP `CONNECT` proxies |
| `proxy-route.ts` | One session's proxy: the list tried in order, the connections kept, passwords, the request sent through |
| `pac-limits.ts` | What a PAC script may build and match |
| `proxy-pac.ts` | A PAC script and its standard functions |
| `pac-run.ts` | The script itself, walked as a tree (`acorn`): it reaches those functions and values of its own, never the page, and a run that does not end is stopped |
| `proxy-page.ts` | A page's `EventSource`, `WebTransport`, `sendBeacon` and frames under a proxy (its `WebSocket`: `socket-hooks.ts`) |
| `session-proxy.ts`, `proxy-realm.ts` | What `setProxy` keeps, and what it takes from the realm |
| `proxy-shown.ts` | The shown pages of other sites, which a proxy set later takes down |

It fails closed: a request the shim can see and cannot send through the proxy is refused. Rules that ask for a proxy and
give none to use are refused too and the session keeps what it had, where Chromium would send those requests straight. The rows of `setProxy`
name what the browser sends itself, which the shim cannot reach, WebRTC among it. A connection to the proxy is an ordinary
`orivon.net` connection, so the site's network permission covers the proxy alone.

An isolated page (`isolated-page.ts`) loaded in such a session sends nothing itself: its `EventSource`, `WebSocket`, synchronous
requests and requests with a password are refused, and its `sendBeacon` goes through the tab. That is so for a page loaded after
the proxy was set, and its bypass rules other than the loopback ones are not read for these.

## Design notes

**Preloads read at run time (`preload-file.ts`).** A path the build listed no bundle for is a file of the app's own,
read from its files each time a page is let go, as Electron reads a preload at each load, so one written after it was
registered is found. Its text is evaluated by the page's own `eval`: the page's policy holds, and one without
`'unsafe-eval'` is named in the console. `require` answers `electron` from the shared runtime, another file of the
app's through `module`'s loader, and Node's modules where `webPreferences` leave the sandbox. Which pages run preloads
is the same as for a bundled one.
A script main writes from one of its own functions by `toString()`, as `electron-log` does, names `process` and
`Buffer` as main's bundle does (`process2`), so those names are bound too, and `webContents.executeJavaScript` binds them
for such a function. In a file the preload requires, `electron` answers as it does in the preload: the shared runtime
registers it with `module`'s loader.

**Page layer (`page-layer.ts`).** A dialog, a menu or a painted window is drawn by the shim in a host element with a
closed shadow root, so the app's styles and queries do not reach it, and put in the browser's top layer, which no
`z-index` of a view or of the app stands over. Styles are constructed stylesheets (`adoptedStyleSheets`), since a
page's policy drops a `<style>` element. A modal makes the page behind it inert, so anything opened over one goes inside
it. Its key and pointer events stop at its own element; a capture listener of the app's on `window` or `document` still
sees them, the event passing there first. What opened something with a key or a click goes on to what it drew, so Enter, Space,
Escape and a click count only when the press began there: not a repeat, not the second click of a double click. While a modal is
open the root element's own style holds it shown, over any `display: none` or zero opacity of the page's, which shows the page
behind the box too. A layer the page removes, or loses with its document, closes, and a modal is told.

**One `ElectronShimError` with a closed `reason` union** (`errors.ts`), not a class per refusal:
every refusal needs the same name, reason and message, and the package's exit criterion is that an
unsupported API throws an error naming why, never a bare `TypeError`. Keep the reasons distinct:
calling an undecided API `'not-built'` tells a porter it is coming when nobody agreed it is, and
calling it `'desktop-shell'` says it is impossible.

**`safeStorage` opens its key while the boot holds the page (`safe-storage.ts`).** Electron's calls are synchronous and
`orivon.secrets`
([`ADR-0033`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/decisions/ADR-0033-an-app-may-hold-an-origin-bound-secret-in-the-os-keyring.md))
is not, so the boot opens a data key, where the site holds `secrets`, before main runs, and the ciphers are then
the realm's `crypto`. The sealed key is in `Local State` of the site's private folder, so it needs `fs` too. A file that
cannot be read or opened is left as it is and `isEncryptionAvailable()` stays `false`: the fallbacks Element Desktop and
AirGap Vault have for a machine with no keyring then apply. An empty file holds no key,
and one tab of the site at a time reads or makes it.

**Each partition is a session of its own (`session.ts`).** As in Electron, `session.fromPartition(name)` answers the
same session for the same name, `defaultSession` for `''`, and otherwise a session with its own cookie store, its own
`webRequest` hooks, its own user agent and its own permission handlers; a `persist:` one keeps its cookies with an
expiry in `<sessionData>/Partitions/<name>/Network/Cookies.json` of the app's private files (the name in lower case,
with what Chromium escapes written `%XX`). Every tab of the site writes that file under one Web Lock, reading it again
there and changing only the cookies this tab changed, so one tab's sign-in outlives another's write; what a tab holds
in memory is its own until it loads again. `fromPath` answers a persistent session of a folder. A window opened
with `webPreferences.session`, or else `webPreferences.partition`, is in that session: its `webContents.session` is
that one, and its page's requests to another origin go with that session's cookies and pass its hooks.

**`netLog`, `contentTracing` and `app.importCertificate` work from what the app itself does.** `net-log.ts` records
through `net-observer.ts`, a global the shim's `http` client and `net` socket call while a log runs, and wraps the pages'
`fetch`, `XMLHttpRequest` and `WebSocket` for that time; a failure carries Chromium's `net::ERR_*` number, and what was
sent is written once an answer comes, as none is for a connection never made. `content-tracing.ts` reads the pages'
performance entries and writes them under Chromium's names and shapes. `client-certificates.ts` keeps an imported PKCS#12
file (`pkcs12.ts` checks its password and lists its certificates) for the requests Chromium makes in Electron, which
`client-fetch.ts` marks with `Symbol.for('orivon.tls.chromiumRequest')`; the shim's `tls` asks for the certificate on a
marked connection that brings none, and `https` keeps those connections apart from Node's own. None of the three reaches
the browser's own network log, tracing or certificate store.

What Electron 44 does with them is recorded by `tests/facts/content-tracing.cjs`, `net-log.cjs` and
`client-certificate.cjs` into `scripts/data/electron-facts.json`, which their tests read. The certificate case imports
into the certificate store of its home folder and refuses to run in a home `record-electron-facts.ts` did not make.

**What a page gets from its session (`session-pages.ts`).** Every page passes through it as it joins: the tab's, and a
window's or a view's.

- **Storage (`session-storage.ts`).** The origin has one `localStorage`, `sessionStorage`, `indexedDB` and `caches`.
  One persistent session has the plain names, which is where the data a site already has is: the tab's, the first time.
  Once there is more than the default session, which one it is is written under the partitions' prefix and read at every
  start, so a partition is found again whichever window is made first. A page in another session sees the four under a
  prefix on every name, and the default session shares the plain names where they are another's. A partition without
  `persist:` has the run's token in its prefix, so it starts empty, and what a closed
  run left is removed when a run first opens one. Cookies the site sets itself, service workers and the origin private
  file system are not split.
  Once the origin holds a partition (this run's, or one an earlier run left), a page of the bare names is given views
  of its storage that leave the partitions out of listings and `clear` (`hidePartitions`). Before then nothing of it is
  replaced.
- **`document.cookie` (`document-cookie.ts`)** reads and writes the session's store beside the browser's own, `httpOnly`
  hidden; a page of another partition has the store alone.
- **Downloads (`download-item.ts`, `downloads-out.ts`).** While the session has a `will-download` listener, a click on a
  download link and `downloadURL` are read through the page or the session into a `DownloadItem`. A save path is written
  with `fs`; `handToBrowser` gives the browser a file with no save path, or one in `getPath('downloads')`.
- **Interrupted downloads (`interrupted-download.ts`).** `createInterruptedDownload` hands `will-download` an item that
  asks for nothing until `resume()`, then asks with `Range` and `If-Range` and writes onto the file at `path`.
- **Service workers (`session-service-workers.ts`).** `serviceWorkers` reads `navigator.serviceWorker`, and each page's
  `register` is heard as the page joins. A page is told nothing of a worker's process, so a worker counts as running
  until it is redundant, its version id is this run's, and every session lists the same ones.
- **Permission handlers (`permission-handlers.ts`)** are asked before the browser, and can only narrow what the person
  granted.

`clearStorageData` and `clearData` empty the session's cookie store and, of the storages named, what its pages keep.
The connections the shim's client holds open for a session's requests are noted in it (`connections.ts`), and
`session.closeAllConnections` closes them. The rows that do nothing, reject or throw go on the sessions' shared
prototype (`inert.ts`), so a partition's session has them too.

**`session.cookies` is a store of the session's own, and only the shim's requests send it (`cookie-jar.ts`,
`session-cookies.ts`, `main-fetch.ts`, `client-fetch.ts`, `cookie-storage.ts`).** In Electron an app's session has a
cookie store that nothing else shares, and so it does here: the jar is never the person's browser cookies for the site or
for any other (a page can write neither, and must not). `get`, `set`, `remove`, `flushStore` and the `changed` event
(`event, cookie, cause, removed`) are Electron's; a cookie with an expiry is written to `<sessionData>/Network/Cookies.json`
of the app's private files and is back at the next start, and one without lasts until the page goes. A page's `fetch`
cannot send a `Cookie` header, so the cookies reach a server through the shim's own client (`client-fetch.ts`): the realm's
`http` or `https` over `orivon.net`, redirects included, with each `Set-Cookie` of an answer kept. Two callers use it,
each for every request to another origin than the site's. `net.fetch` and `session.fetch` (`main-fetch.ts`), which are
main's network as in Electron: no cross-site rule, the session's cookies (none with `credentials: 'omit'`), its hooks,
and the site's network permission for the host. And the page of a window opened with `webSecurity: false` (below). A
request to the site's own origin is the page's `fetch` untouched, and images, frames, `document.cookie` and the `fetch`
of a page that keeps web security neither send these cookies nor change the jar. The client sends the browser's own user
agent, or the one the app gave `session.setUserAgent`, asks for `identity` encoding and decodes an answer that comes
compressed anyway; it refuses a cookie `Domain` of the common public suffixes only (`public-suffix.ts`), not of the whole list. `net.request` sends the session's cookies with `useSessionCookies`.
Each request the client sends is shown to the session's `webRequest` hooks (below).

**A window opened with `webPreferences.webSecurity: false` has a page without the same-origin policy
(`other-origins.ts`, `other-origins-xhr.ts`).** In Electron such a page reads any site's answers and its requests carry the
session's cookies. The window model reads the option and hands the page's realm, before any of its scripts runs, to
`openToOtherOrigins`, which `factories.ts` gives it: the tab's as the first window is constructed, a frame's as a later
window's frame joins. That page's `fetch`, and its `XMLHttpRequest` for an asynchronous request, send a request to an http
or https address of another origin through the shim's client: the host needs the site's network permission, the
session's cookies that apply go with it and none of the person's, and the answer is readable, as a page's own of its origin
is. A request to the page's own origin, any other address, a synchronous `XMLHttpRequest`, and every request of a page with
no Node layer stay the browser's. The tab's realm is main's too, so main's `fetch` takes the same way once such a first
window exists.

**`session.webRequest` holds the app's hooks (`web-request.ts`, `web-request-filter.ts`).** Listeners are held to their
filter's `urls`, `excludeUrls` and `types`, and may cancel a request, send it elsewhere, or rewrite its headers or the
answer's, in Electron's order and with Electron's details: a cancelled one fails as one the browser blocked, a
`Set-Cookie` is kept only once `onHeadersReceived` has had its say, and what the hooks leave is what is sent and read. A
request the shim's client sends passes them: `net.fetch`, `session.fetch`, `net.request`, the page of a window without
web security, and, once a first listener is set, the other-origin requests of every page that a filter takes
(`page-requests.ts`): `fetch` and `XMLHttpRequest` under the browser's CORS rule, judged after `onHeadersReceived`, and
the elements that load an address. Of an element the browser's parser made, and of a frame of another site, only
`onBeforeRequest` hears: the browser has asked for it, or loads it itself. A request of a page for a scheme the app serves passes them too, around its handler
(`scheme-hooks.ts`), where `onCompleted` is called as the answer is handed over. A request to the site's own origin that no
handler answers, a navigation of the web and a stylesheet's `url()` pass no hook. The client speaks HTTP/1.1, so `requestHeaders` names are written as HTTP/1.1 writes them,
`responseHeaders` names in lower case as Chromium shows an HTTP/2 answer, and what a hook gives back is read without
regard to case.

**A page's `new WebSocket` passes the hooks and the proxy (`socket-hooks.ts`, `socket-facade.ts`).** It is the one
wrapper of the constructor, put on once a listener's filter could take a `ws:` or `wss:` address or the session has a
proxy. A socket one takes is a `WebSocket` of the page that is `CONNECTING` until the listeners have answered. Where the
proxy takes the address, the shim's `http.WebSocket` is tunnelled through it with the session's cookies, heard by every
listener, and fails with the proxy's error: it is never the browser's own socket, which would go around the proxy. With
no proxy for the address (none set, a bypass rule, or a PAC script that answers `DIRECT`), it is the browser's own
socket behind it unless `onBeforeSendHeaders`, `onSendHeaders` or `onHeadersReceived` takes the address; then it is the
shim's `http.WebSocket` (the realm's Node layer, under the site's network permission), which sends the headers the
listeners leave and hands `onHeadersReceived` the server's answer before it is checked. The header listeners are asked
once that client's connection is made; a connection the site has no permission for is never made, and the socket is the
browser's instead, with one warning a host. The order and the answers are Electron's (`ProxyingWebSocket`):
`redirectURL` is ignored, and `onCompleted` says `net::ERR_WS_UPGRADE` as the socket opens.

**The schemes of an app are served in the page (`protocol.ts`, `protocol-callbacks.ts`, `scheme-fetch.ts`,
`scheme-elements.ts`, `file-response.ts`).** A service worker sees only http(s), so nothing of the browser can ask an
app's handler; the shim asks it instead, at the places a page asks for an address. `fetch` and `XMLHttpRequest` are
wrapped, and an element whose `src`, `href`, `poster` or `srcset` names a served scheme has the attribute taken off in
the same task it was written (a browser would fire `error` for an unknown scheme), is given a `blob:` of the answer, and
still reads back what the page wrote. A `file:` answer of the app's own files keeps the site's address, which answers
ranges, so a long video streams. Nothing is wrapped until a first scheme is served or a first listener set, so an app
that uses neither pays nothing.

A `Worker` at a scheme's address (`scheme-worker.ts`) is a worker of a small boot that holds what the page posts, is given
the script the handler answers and runs it: from the site where the bytes are its file's, so its imports work, else by
`eval`, where a relative import and `self.location` are not the app's. A page of the scheme asks the same for a path of its
own that the site has no file at. A `SharedWorker` there is not served.

**A window that loads an address of a scheme is `served-page.ts`.** A page the build lists is shown from the site, and the handler is not asked for it.
Any other address is a frame that first loads an empty `blob:` document, which the tab then writes: it has the site's
origin, the address's path and a navigation history, so `navigation`'s `navigate` catches its links and reloads (the
initial `about:blank` has none). The handler's HTML is written with its scripts held, the frame boots the runtime as a
listed page's frame does, and the page host runs each script: from the site where its bytes are the site's file at that
path, else by `eval`, since the site's policy runs no inline or `blob:` script. `eval` takes no module, so a module the
handler makes, and an inline one, is linked from its source by `esm-link.ts` with the rewrite of the shim's
`node:module`, which the extensions' modules use too. A form the page posts is a load of its own:
the `navigate` event has its fields, which reach the handler as a `POST` in the form's encoding.

**`net.request` is `net-request.ts`,** Electron's `ClientRequest` and `IncomingMessage` over the realm's `Writable` and
`Readable` and the shim's client, in the request's session. The body is read whole before it leaves.

**`app-links.ts` backs the links half of `app` on `orivon.app`, and answers differently from Electron where the person
decides.** `setAsDefaultProtocolClient(scheme)` returns at once, as Electron's does, but the answer is `true` only when the
app already is the default: otherwise, after `ready`, it asks `requestSchemeHandler` (which needs a click or key press, and
a scheme the manifest lists) and answers `false` while the question is open, so `isDefaultProtocolClient` is what reads the
result; before `ready` it asks nobody. That read is the state as the app loaded plus the app's own requests since, and a
change made in Settings shows at the next start; `removeAsDefaultProtocolClient` answers `false`.
`app.on('open-url', (event, url))` works before `whenReady()`, and subscribes to `onOpenUrl` only while a listener exists:
a link sent while there is none waits, held for the page, until the app adds one
([`ADR-0072`](https://github.com/OrivonBrowser/orivon-mvp/blob/main/docs/decisions/ADR-0072-a-link-scheme-an-app-declares-opens-in-the-app-the-person-chooses.md)).

**Menus are drawn in the page (`menu.ts`, `menu-host.ts`); a `Tray` shows no icon (`tray.ts`).** `menu.ts` holds what a
menu is and what a click on an item does, with no DOM, `menu-template.ts` the order a template is built in, and
`menu-roles.ts` the labels, accelerators and actions of the roles, as recorded from Electron; `menu-host.ts` what shows
one: the bar (`menu-bar.ts`), `popup`, the accelerators (`menu-keys.ts`, `accelerators.ts`, and `menu-editing.ts` for
the keys a field keeps) and the menu members of a window and of `app`. `menu-draw.ts` draws in the page layer. A press
with the pointer leaves the focus where it is, so an edit role acts on what the person had selected; a menu walked with
the keys takes the focus to the item chosen, which a screen reader then says, and gives it back before anything runs. The
roles call public members of `webContents`, the window and `app`, so each does what that member does.

The bar is drawn only for a menu the app set: Electron draws its default menu for an app that sets none, which here
would cover the page of an app that never asked for a menu. It is an overlay at the top of the tab and takes no room: a
tab's viewport cannot be made smaller, and rewriting the page to leave a strip free changes what every coordinate and
length in it means. So it shows for a moment as the menu is first set, and after that only when asked for. A key is read
after every listener of the page's, and an event a script made is not read at all.

What a member of `electron` does where no file builds it (nothing, a rejection, a throw) is one table,
`support-rows.ts`: `inert.ts` gives each such member to its module, class or instance, makes the export whose own row
says every function of it throws (`globalShortcut`), and `support.json` is written from the same rows.

**One refusal mechanism, `unimplemented.ts`'s `refusingProxy`**, reused for an export of Electron no file here
builds (`systemPreferences`, `contentTracing` and the rest: `runtime.ts`'s stand-ins, which refuse every name) and for one extra method
(`dialog`'s others). An object that is built refuses only the members Electron has on it, listed in `generated/refused-members.ts` from
`scripts/data/electron-members.json` (rewritten from Electron's type file by `scripts/electron-members.mjs`) and the support rows;
any other name, on an object or on the module, is `undefined`, as on Electron's. `src/shim/` reuses the proxy with its own error type.

**Every export name of Electron is a named export (`generated/exports.ts`).** An ES module namespace
(`import * as electron`, `await import('electron')`) cannot be intercepted: a name never declared as an export reads
`undefined`, by spec, and `import { thatName }` fails at bundle time, outside `ElectronShimError`. So the named
exports are generated from Electron's own type file, one per export of the Electron the file names, each the member of
the realm's one module. A name Electron does not have reads `undefined` off the default export (or
`require('electron')`), and a named import of it fails at bundle time, as Node fails to link one.

`electron` is no dependency here, so what the tests read of Electron's type file is the excerpt committed as
`scripts/data/electron-dts-excerpt.txt`: the lines the writer reads, in the file's own words. The list of exports, the
runtime's `electron` module and the Electron rows of `support.json` are each held to it in every run, and the excerpt to
the real file where `ORIVON_ELECTRON_DTS` names one.

**`file-urls.ts` rewrites `file:///orivon/app/<path>` where a page sets a media or image address.** An Electron
app builds `'file://' + path` for its own files, and Chromium refuses a `file:` URL on an http(s) page before a
request leaves. The rewrite turns that address into `/orivon/app/<path>`, which the app's origin answers from its
files (ADR-0070), through `src` on `<audio>`, `<video>`, `<img>` and `<source>`, `setAttribute('src', ...)` on them
and `new Audio(url)`. It installs as a realm's Electron runtime is composed, because only an Electron port builds such
URLs; the Node shim has no use for it. Any other `file:` URL is left alone. Markup an app parses and CSS
`url(file://...)` are not covered: an app that needs them uses the root-absolute path.

**`desktopCapturer` runs Orivon's picker, and serves what the person picked.** `getSources` calls the page's
`getDisplayMedia` (so the picker, the sharing indicators and the stop control are Orivon's, never the app's), keeps
the stream under an id `orivon-shared:<random>` and resolves that one source: the person chose it, so there is no
list to enumerate. The app hands the id back through the legacy
`getUserMedia({ video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId } } })` call, which the shim
answers from the held stream once, in its promise form or in the callback forms `navigator.webkitGetUserMedia` and
`navigator.getUserMedia` (success and error callbacks, a turn later), so a legacy call never reaches the browser. The
picker captures video only: audio asked beside it is dropped, and a
`getSources` stream carries none. Any other `chromeMediaSource` call (an id nothing holds, `'tab'`, desktop audio
alone) rejects with `NotAllowedError`, because Electron would otherwise hand that legacy request the entire screen
with no picker; every other `getUserMedia` call passes through. A stream the app does not take within 60 seconds is
stopped. A cancelled picker resolves `[]`. Electron's `getSources` asks nobody and apps call it on an interval to
refresh thumbnails, so one picker serves the calls made while it is open, a picked source is answered again with a
fresh thumbnail until the app takes its stream (the 60 seconds starting over), and after a closed picker the answer is
`[]` until the next click. The held capture is live: the sharing indicator stays on. `thumbnail` is one frame at
`thumbnailSize` (150 by 150 when omitted, scaled to fit, empty at 0 by 0) as a `NativeImage`; `display_id` is `''`,
`appIcon` is `null`, and `fetchWindowIcons` has nothing to fetch. The app needs `media.screen` declared, and
`navigator.mediaDevices` (a secure context) to be present.

**`clipboard` has the shape of the Electron the app was built for (`clipboard.ts`).** Electron 44 made it the W3C
shape (`read`, `write` and `has` over `ClipboardItem`s, every answer a promise); before it the calls are synchronous.
The version is the boot's (or the identity script's) `identity.electron`, and both sets of names exist either way.
A write reaches the system through the page's own copy (`execCommand('copy')` with a listener that fills the event),
which carries text and HTML and is synchronous; an image or a `web <type>` entry goes through
`navigator.clipboard.write` (`clipboard-system.ts`). A write the browser refuses for want of a click is made at the
next click or key press, unless something is copied or the page loses the focus first, since the person may then have
copied elsewhere. A read answers from a mirror (`clipboard-mirror.ts`): what the app wrote, what was copied or cut on
any page of the app's, by the browser (the selection, or what the page's own handler put on the event) or by
`navigator.clipboard`, and what was last pasted into one, taken at the capture phase so an app listener that stops
propagation cannot hide it. The window model has the mirror follow each window's and view's document, and a page with
an origin of its own reports what it copied over its agent's port. The tab takes that
report only where it sees the person at the page (its frame has the keyboard, or they just pressed over it), as it does
for a press the page reports. A page cannot read the system clipboard: `execCommand('paste')` answers `false` whatever it is granted
(`scripts/data/electron-facts.json`, `page-clipboard`). `clipboard.selection` is a mirror of its own that follows the
page's selection; nothing in a page writes that clipboard.

**Where the person allows reading, the mirror is filled from the system (`clipboard-read.ts`).** Nothing is read before
the app calls a function that reads; the person is asked at the first such call that follows a click (`web-ask.ts`, the
one way the package asks), and the system's text, HTML and PNG are then read at each such call, when the window gets the
focus or becomes visible, and after a copy, cut or paste in the page. The permission is queried afresh each time: in
Orivon an undecided one reads `denied`, and a status once answered never changes. A synchronous call answers what the mirror holds, so it can be old. An
answer whose text is the mirror's is the same copy, which keeps the RTF and custom formats a page cannot read. A window's
`focus` waits for that read, briefly, so a handler that reads finds the new copy, and no `blur` passes it
(`focus-order.ts`).

**An image is its pixels per scale factor (`native-image.ts`, `image-codecs.ts`).** Premultiplied BGRA, as Skia keeps
them, so `toBitmap` and `createFromBitmap` are Electron's; PNG is `fast-png`'s (given the chunks of the picture alone, its data held to what its size takes: `png-bounds.ts`) and JPEG `jpeg-js`'s, both synchronous,
as `nativeImage`'s calls are. What a running Electron answers to the odd arguments is recorded
(`tests/facts/native-image.cjs`) and the same case is run over this folder's. `app.getFileIcon` draws a sheet with the
extension on it (`file-icon.ts`).

**`shell.openExternal` opens the address with `window.open(url, '_blank', 'noopener,noreferrer')`.** The browser is the
system's handler: an `http(s)` address opens a tab (in front, as a click on a `target=_blank` link does), and an address
another program handles (`mailto:`, `magnet:`) meets the external-link question, which the window-open handler raises
exactly as a clicked link does. `noopener` makes `window.open` return `null` whether the tab opened or the browser
declined, so the returned window says nothing and the promise resolves once the call returns; a string that is not an
absolute URL rejects with `invalid-usage` before any window is asked for. Electron's `options` are ignored.

**`shell.trashItem` moves to a trash of the site's own (`trash.ts`).** A tab reaches no trash of the person's, so the
site's private folder holds one, laid out as a Linux desktop's, and entries older than 30 days are removed at the first
deletion of a page. What the person deleted is in the app's trash, not in the computer's. A file of the site's own is
moved there with `fs.promises` of the runtime's Node layer, so it moves what `fs.rename` moves under the site's root.

**What is in a picked folder is copied, then deleted (`trash-picked.ts`).** The order keeps the person's file safe: walk
it, copy it 1 MiB at a time, flush, read each copy back byte by byte against the original, walk again and compare names,
sizes and dates, write the entry's `.trashinfo` (until then it is marked `X-Unfinished=true`), and only then delete
through the pick, file by file, stopping at a file that changed or a folder something appeared in. A folder ends
with the pick's `rmdir` where the browser has it, which takes it only while empty, so a file made meanwhile is kept. A folder of many
files meets the site's call budget, so each call on the pick is asked again while the browser answers that it is busy. A failure before the
deletion removes the copy; one during it keeps the copy and names what is left. A pick has no `lstat`, so a link that
stays inside the folder is copied as what it points at; the deletion asks every folder to go without `recursive` first,
which removes a link and is refused by a real folder, so it never deletes through one. A file or folder picked by itself
has no call that deletes it, and is refused, as are a path with nothing there, one outside the site's files and a folder
that holds the trash. The reason follows Electron's message.

**`shell.openPath` hands a file to the browser (`open-path.ts`).** A type shown without running anything opens as a
`blob:` tab; any other is a download, since a `blob:` of the app's own markup would run with the site's grants.
`showItemInFolder` draws a notice that offers a copy.

**`nativeTheme.themeSource` is carried to the page (`color-scheme.ts`).** A page cannot change what
`prefers-color-scheme` matches, so the media rules it can read are rewritten while a scheme is chosen, `matchMedia` for
the scheme answers it, and the root's `color-scheme` is set; `system` puts every original back.

**`powerMonitor` reads sleep off the clocks (`power-monitor.ts`)** and counts idle time from input on the tab's page, so
an app that locks an idle person out errs towards locking. Where the person allows the site to know whether they are
idle, `IdleDetector` says instead; `screen` lists every display through `getScreenDetails()` in the same way
(`screen.ts`). Both ask at the first call that follows a click.

**The tab's marks (`tab-marks.ts`).** `app.setBadgeCount` is the web's badge, `BrowserWindow.setProgressBar` of the first
window and `webContents.openDevTools` are `orivon.app`'s, which a browser that does not offer them leaves undefined; the
developer tools open only while a click or a key press is handled, and a page cannot close or see them.

**IPC is two-sided, as in Electron (`ipc.ts`).** A page's `send`, `invoke`, `sendSync` and `postMessage` reach its
`webContents`, `webContents.ipc`, then `ipcMain` (through `ipcMain.emit` as it stands at delivery), never the page's own
listeners; `webContents.send` and `event.reply` reach that page's `ipcRenderer` only, queued until its `dom-ready`.
`send` is delivered in a later task. `sendSync` has no process to block on, so it delivers what is still waiting, runs
the channel's main-side listeners on the spot and answers the first `returnValue` set. Electron's documentation
recommends always setting `returnValue` and gives an unanswered call no meaning, so that case throws an
`ElectronShimError` (`invalid-usage`) naming the channel, telling no listener, a silent one and an async one apart: the
answer has to be set before the listener's first `await`, and an app that needs a late answer calls `invoke`. `invoke`
asks `webContents.ipc`'s handler first and rejects with Electron's `Error invoking remote method` message. Every
argument and answer is copied at the send as Electron's IPC copies it, in one realm as across two (`ipc-copy.ts`): the
receiver realm's `structuredClone` of the sender's values, so an instance of a class arrives as a plain object of its
own data and a `Buffer` as a `Uint8Array`, and Electron's error, `An object could not be cloned.` (`Failed to serialize
arguments` for `webContents.send` and `event.reply`), for a function, a promise, a symbol, a weak collection, and an
object of the platform or a `SharedArrayBuffer`, which Electron's main has no class for though a page's clone would copy
it. `on`, `once`, `addListener`, `off`, `removeListener` and `removeAllListeners` return the emitter as Electron's do.

**`powerSaveBlocker` is a counter over one `navigator.wakeLock` screen lock (`power-save-blocker.ts`).** The web offers
only a `'screen'` lock, so both types map to it: `prevent-display-sleep` is exactly that, and `prevent-app-suspension`
(system awake, screen allowed off) is answered by the stronger lock because the app's stated need is to keep running and
a screen that stays on costs less than an app that is suspended. Electron likewise lets the stronger type win while
both are started. The lock is requested for the first started id and released with the last `stop`; a request that
resolves after the last id stopped is released at once. The platform drops the lock whenever the page is hidden, so the
shim asks again on `visibilitychange` to visible while an id is started, and does not ask while hidden. A refused
request, a page with no `navigator.wakeLock` and a synchronous throw from the request each leave a console warning and
nothing else, since Electron's `start` cannot fail and the web says only that a request settles, granted or refused.
`isStarted(id)` answers whether the app started that id and has not stopped it, never whether the platform holds the
lock right now, since Electron's answer is about the blocker the app created. `stop` answers `false` for an id that is
not started. A type other than the two Electron names throws `invalid-usage`.

**`dialog` returns stand-in paths, and `picked-paths.ts` is where they are answered (ADR-0091).** `showOpenDialog` is Orivon's own picker
(`orivon.fs.userSelected`) and `showSaveDialog` is the web's `showSaveFilePicker`; each registers what the person picked in a table
and returns `/orivon/picked/<id>/<name>` (a folder: `/orivon/picked/<id>`), which `src/shim/fs/` routes to the pick's handle. The table is a
module here and not a global: the dialog fills it, `src/shim/` reads it, and the shared runtime holds one instance of each module. Main's
bundle has an instance of its own of a module it carries, so what it carries reads the table through `RuntimeApi.picked`. A
Worker or a forked child has a table of its own, so a path made in the page is stale there. The id is random, never a counter, so a path from before
a reload cannot name another pick. A path is normalised before it is matched. **What each Electron option becomes:** `openFile`,
`openDirectory` (wins when both are given, as on Windows and Linux) and `multiSelections` choose the picker's shape, and `multiSelections` on a folder is
ignored; the other `properties`, `defaultPath`, `title`, `buttonLabel` and `message` are not applied, since the picker is worded to name the
app that asks, and each is named once in the console. The picker does not filter: a file whose extension is outside `filters` (`*` allows
any) is said to be so in a message box, whose button is the click that opens the picker again. A save dialog takes `defaultPath`'s last segment
as `suggestedName` and turns `filters` with real extensions into `types`; its other options are named once and not applied. The window argument
only orders message boxes. A call with no click or key press a moment before rejects (`invalid-usage`) naming the click, never resolves as a
cancel, because a cancel would tell the app the person declined; a dismissed save dialog is `{ canceled: true, filePath: '' }`. A picked file's
stand-in path ends in the name its handle carries (the basename, never a folder), made safe as one path segment, and `picked-file` where a handle
carries none; a saved-to file keeps the browser's name. `showOpenDialogSync` refuses as `desktop-shell`: a page cannot stop for a pick.
`showSaveDialogSync` asks for the name with `prompt` (with `title` and `message` as its question) and answers a pick held in memory
(`downloadedFileHandle`): each finished write is handed to the browser as a download, once for each content, since no file of the person's can be
chosen without a promise. `showCertificateTrustDialog` throws a `TypeError`, as Electron on Linux does. Any other member of `dialog` refuses
as `unimplemented`.

**Picks are held for synchronous calls (`picked-sync.ts`).** No wire serves a synchronous call on a pick, so what such a call may ask
for is read before the dialog's promise resolves: where the program names a synchronous file call (the flag the plugin's scan sets,
`src/shim/bundler/sync-agent.ts`), the names and sizes of what was picked (up to 20,000 entries of a folder) and the bytes of each file
up to 64 MiB; else a picked folder's own names and a picked file's size. `readPickedSync`, `statPickedSync`, `readdirPickedSync` and
`writePickedSync` answer from that at once. What is there and not held throws `EAGAIN` and is read behind; past a size limit it is
`ENOSYS` naming the asynchronous call; `ENOENT` is only ever said of what the pick says is not there. `picked-budget.ts` keeps at most
256 MiB for all picks together, letting the file used longest ago go first (never one with a write waiting), and waits at most 20 s of
one pick's reading for the site's call budget, after which nothing more is asked. A parent window that closes lets its picks' bytes go.
A write changes memory at once and is carried out behind, in order, through the pick's handle; one that fails is written to the console
and thrown by the next write of that file; a rename of the file is refused, so what is cut short replaces no whole one. A descriptor carries out only the bytes it changed (`picked-changes.ts`),
and `rmdirSync` takes a folder only while the pick still finds it empty, so what another program saved there stays. The handle the table holds wraps the pick's own, so an asynchronous call waits for the writes
in flight, and what it changes is seen by the synchronous ones. What another program changes after the pick is not seen by them. The
`fs` of the Node shim answers its synchronous calls on a picked path from these and from the descriptor, `mkdir`, `rm` and `rename`
forms beside them (`src/shim/fs/sync-target.ts`). A write that fails behind is also the process's uncaught exception, since the call
that made it has returned.

**Message boxes (`message-box.ts`).** `showMessageBox` is a modal of the page layer: the text is set as text, Enter presses the focused button
(`defaultId` first), Escape and an aborted `signal` answer `cancelId`, which is chosen as Electron chooses it (`tests/facts/message-box.cjs`),
and `&` marks an access key with `normalizeAccessKeys`. A box waits for the one before it of the same parent window, and one aborted
while it waits answers at once. A box the page takes away is drawn once more; taken again, it answers `cancelId`. `showMessageBoxSync` has to
stop the page, which only the browser's own boxes do: `alert` for one button, `confirm` for two, with "OK: label. Cancel: label." after the
text, and `prompt` listing the buttons by number for three or more, asked again after any other answer. A browser may let the person stop a page's
boxes, after which each answers its refusal at once, so Cancel is always the button a cancel answers. `showErrorBox` draws a box and returns at
once; while the page is still loading it is an `alert`.

**A saved-to file is a `FileHandle` over a web writer that commits on close (`web-file-handle.ts`).** A `FileSystemFileHandle`'s writer shows
nothing in the file until it closes, so the adapter keeps one writer open, serialises every call so two writes never open two writers, and commits (closes it)
on `sync`, on `close`, and before any `read`, so that sees what was written; `stat` answers the size the writer has reached. `src/shim/fs/` closes the handle at the end of each call that
wrote, so `writeFile`, `appendFile` and a finished write stream are on disk when they report done. The writer is opened with `keepExistingData`, so a
write at an offset keeps the rest; `writeFile` empties the file first. A writer whose write or commit failed is dropped with what it held, the caller having been told,
and the next call opens another. A failed web call is turned into an error with the closed code the Node shim maps
(`NotAllowedError` to `denied`, `NotFoundError` to `notFound`, `QuotaExceededError` to `limit`). The browser's picker creates the file empty as soon as the
person chooses it, which Electron's does not.

**What no other file builds is `unlisted.ts`'s (`webUtils`, `Notification`, `BrowserView`, the exports of macOS and
Windows, and the members of a window, a `webContents`, `app` and a session that nothing else gives).** Each was measured in
a running Electron (the `exports-*` and `notification` cases). A name Electron has on macOS or Windows alone reads
`undefined`, as on Linux. `webUtils.getPathForFile` answers a picked path (`picked-paths.ts`) over the file's own bytes, so a
dropped file is read and never written. A `Notification` is the browser's own where the person allows the site to
notify, asked at the first `show()`, which waits for no answer: until then a card in the page layer, as is one with `actions` or `hasReply`, which the
browser's cannot draw (`notification.ts`); where the page is out of sight that one has the browser's own beside it, as one
notification. `findInPage` marks with the CSS highlight API, and `sendInputEvent` dispatches untrusted events and does
by hand what the browser does on real input.
