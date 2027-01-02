// Generated from esbuild-plugin.ts and the files it imports, which hold the comments, by tests/plugin-js.test.ts (ORIVON_WRITE_PLUGIN_JS=1). Do not edit.
import type { Plugin } from 'esbuild';
/** Whether `file` is one that `napiRuntimeSource` may change, for a bundler's filter (napi-runtime.ts). */
export declare function napiRuntimeFile(file: string): boolean;
/** `source` of `file` as a page's bundle takes it, or undefined where it is left as it is (napi-runtime.ts). */
export declare function napiRuntimeSource(source: string, file: string): string | undefined;
/** Where a package's WebAssembly half takes `@emnapi/*` from, in place of its own folder (napi-runtime.ts). */
export declare function napiResolveFrom(request: string, importer: string): string | undefined;
/** What a page takes for a napi-rs package that names no build for it (napi-runtime.ts). */
export declare function napiHalfFor(request: string, folder: string): {
    readonly name: string;
    readonly from: string;
} | undefined;
/** The directory every Node-shaped path in an app agrees on (virtual-root.ts). */
export declare const virtualRoot: string;
/**
 * The options of this package's tsconfig.json that change the code esbuild writes: `strict` (so `alwaysStrict`,
 * the `"use strict"` directive), `target` (which sets the default of `useDefineForClassFields`) and
 * `verbatimModuleSyntax` (an import is kept unless it is `import type`). Typechecking-only options are left out.
 * esbuild reads a tsconfig.json only for files outside `node_modules`, and attaches it only to a file its own resolver
 * found, so the plugin hands these to `esbuild.transform` for every `.ts` file of this package, in a checkout and installed
 * alike; another build tool applies them to the `.ts` files below the package's `src/` itself. tests/tsconfig-options.test.ts
 * holds them equal to tsconfig.json, which the typechecker reads.
 */
export declare const shimTsconfigRaw: {
    readonly compilerOptions: {
        readonly strict: true;
        readonly target: 'ES2023';
        readonly verbatimModuleSyntax: true;
    };
};
/** The declaration a port's manifest carries so Orivon serves `sqlite3.wasm` from the one copy it keeps (a `library` of the manifest's `integrations`). */
export interface SqliteLibraryDeclaration {
    readonly type: 'library';
    readonly id: string;
    readonly name: string;
    /** `lib.sqlite3@<version of the engine package>`. */
    readonly library: string;
    /** The path of the file in the port's bundle. */
    readonly module: string;
    /** SHA-256 of the engine's `sqlite3.wasm`, lower-case hexadecimal. */
    readonly hash: string;
}
/**
 * The `library` declaration for the engine's `sqlite3.wasm`, as the port's manifest states it. `module` is where the port
 * serves the file in its bundle: beside the bundle, as `shimAssets()` places it, unless the port says otherwise.
 */
export declare function sqliteLibraryDeclaration(module?: string): SqliteLibraryDeclaration;
/**
 * Files a port copies next to its bundle and lists in its manifest's `assets`: the SQLite engine fetches `sqlite3.wasm`
 * relative to the module that holds its code, and `orivon-shim-sync-agent.js` is the page's helper for synchronous calls
 * past its cap (fs/sync-agent.ts). A file that Orivon keeps once for every site that carries it also names the `library`
 * declaration the port's manifest adds for it.
 */
export declare function shimAssets(): readonly {
    readonly name: string;
    readonly path: string;
    readonly library?: SqliteLibraryDeclaration;
}[];
type BrowserEntries = readonly (readonly [string, string | false])[];
export interface PackageInfo {
    readonly dir: string;
    readonly name: string;
    readonly main: string;
    readonly browser: BrowserEntries;
}
/**
 * The package a file belongs to: its nearest package.json that names a package. A nested
 * package.json that only sets `type` (uuid's `dist/cjs/`) is part of the package above it.
 * Exported for the plugin's own tests.
 */
export declare function packageOf(file: string): PackageInfo | undefined;
/** What a package's `browser` field says about `wanted`: another file, `false` for empty, or undefined. Exported for the plugin's own tests. */
export declare function browserRule(info: PackageInfo, wanted: string): string | false | undefined;
/**
 * For another esbuild plugin whose `onLoad` answers for a file, which this plugin's pass then never sees: the text it is
 * about to return, with the calls that carry `AsyncLocalStorage`'s store across each `await`. `source` is JavaScript,
 * or TypeScript with no `enum`, JSX or parameter property; the answer goes under the same loader.
 */
export declare function carryContext(source: string, file: string): string;
export declare function packagedPrograms(): readonly {
    readonly name: string;
    readonly path: string;
}[];
export declare function startsPrograms(file: string): boolean;
/** The files a site that starts programs, or reads large files at once, serves at its root: the page's helper, what it runs a child with, and `node`. */
export declare function siteHelpers(project: string): readonly {
    readonly name: string;
    readonly path: string;
}[];
/** For `orivon-shim/vite`: the text of each script written in a page (page-scripts.ts). */
export declare function pageScripts(html: string, built: boolean): ReadonlyMap<number, string>;
/** What a site's program needs before its first line (sync-agent.ts, `needsOf`); undefined where it needs nothing. */
export declare function siteNeeds(entry: string, follow: (specifier: string, file: string) => Promise<string | undefined>, given?: (file: string) => string | undefined): Promise<{
    readonly need: 'always' | 'large' | 'none';
    readonly spare: boolean;
    readonly database: boolean;
    readonly looks: boolean;
    readonly runsChild: boolean;
} | undefined>;
/**
 * A file of a site with its own name in the place of `__dirname`, `import.meta.filename` and the like, and the scripts it
 * starts as a child or a thread registered at the address the expression `address` answers has (other-builds.ts).
 * Undefined where the file asks for neither.
 */
export declare function adaptSource(source: string, file: string, root: string, address: (script: {
    readonly file: string;
    readonly output: string;
    readonly served: readonly string[];
}) => string | undefined): string | undefined;
/** For `orivon-shim/vite`: a file whose `process.env` is read as it runs (other-builds.ts). */
export declare function liveEnvironment(source: string): string;
export declare function carryMapped(source: string, options: {
    readonly carrier: string;
    readonly scripts?: 'require';
    readonly mappings?: string | undefined;
}): {
    readonly code: string;
    readonly mappings: string;
} | undefined;
/** Which code of a built Electron app a bundle holds: the page's own scripts, the main process, the preload, or a utility process. */
export type BundleRole = 'page' | 'main' | 'preload' | 'process';
/** One import of a package that `standIns` answered with a module that throws when required. */
export interface StandIn {
    /** `builtin`: a Node built-in the shim has no module for. `addon`: a native addon, a `.node` file. */
    readonly kind: 'builtin' | 'addon';
    /** The specifier as the package wrote it: `cluster`, `node:sea`, `./build/Release/addon.node`. */
    readonly name: string;
    /** The file that imports it, as esbuild names it: an absolute path. */
    readonly file: string;
    /** The line of `file` that first names it, from 1; 0 where it was not found. */
    readonly line: number;
}
/** `since`: only where the version of the package installed for the importing file has this major version or a later one. */
export interface Replacement {
    readonly file: string;
    readonly since?: number;
}
/** Each option but `asyncContext` is off where it is left out; README.md says what each is for, and what the plugin does with none. */
export interface ShimPluginOptions {
    /**
     * `'node'`: a package with a Node build and a browser build gives the Node one, whatever `platform` says, as a page
     * with Node integration takes it. `'browser'`: the browser one where `platform` is `'browser'`. Left out, it is
     * `'node'` under `role: 'main'` and `'process'` and `'browser'` otherwise; `platform: 'node'` always takes Node's.
     */
    readonly builds?: 'node' | 'browser';
    /**
     * `'bundled'`, the default: the shim's modules are in the bundle. `'shared'`: the bundle holds none of them. Each
     * built-in and `electron` is a stub that reads the module from the one runtime a built Electron app loads first
     * (`globalThis.__orivonElectron.runtime.require`), so main, the preload and the page share one instance of each,
     * and the free name `process` is the runtime's `process(role)`. `node:sqlite` alone stays in the bundle.
     */
    readonly modules?: 'bundled' | 'shared';
    /** Under `modules: 'shared'`, whose `process` the bundle sees; `'page'` where left out. Not read otherwise. */
    readonly role?: BundleRole;
    /**
     * What `__dirname` and `__filename` answer in each module that reads one, from the config of the page's boot as
     * the bundle runs. `'main-folder'`: the built main's folder, for every module. `'source-folder'`: each module's own
     * folder, as it lies below `appRoot`, under the app path. Left out, the two names are the free names esbuild leaves.
     */
    readonly dirname?: 'main-folder' | 'source-folder';
    /** For `'source-folder'`: the folder the app path stands for. The build's working folder where left out. */
    readonly appRoot?: string;
    /**
     * Given a list, an unmapped built-in or a `.node` file that a package in `node_modules` imports no longer fails the
     * build: it becomes a module that throws by name when required, and is added to the list. The list holds the
     * stand-ins of the build that ran last, in order of file and line. In the app's own files both stay build errors.
     */
    readonly standIns?: StandIn[];
    /**
     * Whether the app's async functions are rewritten so that `AsyncLocalStorage`'s store and the ids of async_hooks
     * follow an `await`. `'auto'`, the default under `modules: 'bundled'`: when the app's own code asks for
     * `async_hooks`, `domain` or `node:test`. `true`, the default under `modules: 'shared'`, where each bundle is built
     * alone and cannot know whether another asks, rewrites whatever the app imports. `false` rewrites nothing.
     */
    readonly asyncContext?: boolean | 'auto';
    /**
     * A `fork` of a file the build can read is bundled beside the output, under `orivon-child/`, for the site to list in
     * its manifest (child-modules.ts). `false` leaves every child to the build that uses the plugin, where it bundles them
     * itself; a list names, against the app's folder, the files a program forks by a path it makes only as it runs.
     */
    readonly forks?: false | readonly string[];
    /**
     * Where the Worker runtime a child, a fork or a thread starts from is. `'bundle'`, the default: packed in the bundle,
     * unpacked at the first start. `'file'`: written beside the bundle as `orivon-shim-worker.js` (and
     * `orivon-shim-worker-wasix.js` and `-wasix-window.js`, a WASIX program's), for the site to serve and list in its manifest's `assets`; a page
     * that starts no child never loads it (worker-runtime-file.ts). Not read under `modules: 'shared'`.
     */
    readonly workerRuntime?: 'bundle' | 'file';
    /** Set by the plugin, so that a child's build tells the build that writes the files. */
    readonly workerRuntimeUse?: {
        found: boolean;
    } | undefined;
    /** Set by the plugin on the build of a child, never by its caller. */
    readonly shared?: {
        readonly found: Map<string, {
            readonly path: string;
            readonly file: string;
            guessed: boolean;
            held?: boolean;
        }>;
        readonly from: string;
    };
    /**
     * npm packages answered by a module of the build's own, beside the ones this package stands in for: by the name code
     * imports, the module's file. A `require()` of one answers the module's default export where that is a function or an
     * object. A name the shim answers itself is an error.
     */
    readonly replace?: Readonly<Record<string, string | Replacement>>;
    /** Native add-on packages whose binding throws when it is called and not when it is required (`addon/deferred.ts`). */
    readonly deferAddons?: readonly string[];
    /**
     * Files of the app that run apart from the page: a `require.resolve` that names one answers its path, and no bundle
     * holds it. A relative one is taken from the build's working folder.
     */
    readonly apart?: readonly string[];
    /** Given a list, the plugin fills it with each child bundle it wrote: its name below the output, and its path. */
    readonly children?: Array<{
        readonly name: string;
        readonly path: string;
    }> | undefined;
}
export declare function orivonShimPlugin(options?: ShimPluginOptions): Plugin;
export {};
