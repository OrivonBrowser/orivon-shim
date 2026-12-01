// Generated from esbuild-plugin.ts, which holds the comments, by tests/plugin-js.test.ts (ORIVON_WRITE_PLUGIN_JS=1). Do not edit.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
const HERE = fileURLToPath(new URL(".", import.meta.url));
const SHIM_DIR = fileURLToPath(new URL("../", import.meta.url));
const PACKAGE_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const TABLE = JSON.parse(readFileSync(`${HERE}alias-table.generated.json`, "utf8"));
const virtualRoot = TABLE.virtualRoot;
const shimTsconfigRaw = {
  compilerOptions: { strict: true, target: "ES2023", verbatimModuleSyntax: true }
};
const NOTICE = "/*! @orivon/shim, MIT License. Copyright (c) 2026 Davide Martinico. The full licence text: https://github.com/OrivonBrowser/orivon-shim/blob/main/LICENSE */";
function withNotice(contents) {
  return `${contents}
${NOTICE}
`;
}
const NODE_BUILTINS = new Set(builtinModules);
const EMPTY_MODULE = `${HERE}empty.cjs`;
const PACKAGE_RESOLVE_MARK = "orivon-shim-package-resolve";
const REQUIRE_NAMESPACE = "orivon-shim-require";
const PLUGIN_RESOLVED = "orivon-shim-plugin-resolved";
const IS_CHECKOUT = existsSync(join(PACKAGE_ROOT, "tsconfig.json"));
const PACKAGE_SOURCES = `${join(realpathSync(PACKAGE_ROOT), "src")}${sep}`;
const PROBE = "orivon-shim-lookup";
const lookups = /* @__PURE__ */ new Map();
function lookupPaths(fromDir) {
  let found = lookups.get(fromDir);
  if (found === void 0) {
    found = createRequire(join(fromDir, "orivon-shim-lookup.js")).resolve.paths(PROBE) ?? [];
    lookups.set(fromDir, found);
  }
  return found;
}
function installedAt(name, fromDir) {
  for (const base of lookupPaths(fromDir)) {
    const candidate = join(base, name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
  }
  return void 0;
}
function shimPackageDir(name) {
  const dir = installedAt(name, HERE);
  if (dir === void 0) throw new Error(`'${name}', a dependency of the Orivon shim, is not installed where Node finds packages from ${HERE}`);
  return dir;
}
function sqliteEngine() {
  return join(shimPackageDir("@sqlite.org/sqlite-wasm"), "dist", "index.mjs");
}
function wrapperName(file) {
  return relative(PACKAGE_ROOT, file).split(sep).join("/");
}
function requireWrapper(file) {
  return { path: wrapperName(file), namespace: REQUIRE_NAMESPACE, pluginData: file };
}
const SHIM_SUBPATHS = {
  "orivon-node-shim/sqlite-ready": join(SHIM_DIR, "sqlite", "ready.ts")
};
const PACKAGE_REPLACEMENTS = {
  "better-sqlite3": join(SHIM_DIR, "sqlite", "better-sqlite3.ts")
};
function shimAssets() {
  return [{ name: "sqlite3.wasm", path: join(shimPackageDir("@sqlite.org/sqlite-wasm"), "dist", "sqlite3.wasm") }];
}
function packageRequest(name) {
  return NODE_BUILTINS.has(name) ? `${name}/` : name;
}
const packages = /* @__PURE__ */ new Map();
function packageOf(file) {
  let dir = dirname(file);
  const visited = [];
  for (; ; ) {
    const known = packages.get(dir);
    if (known !== void 0 || packages.has(dir)) return known;
    visited.push(dir);
    if (existsSync(join(dir, "package.json"))) {
      const json = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      if (typeof json.name === "string") {
        const main = typeof json.main === "string" ? json.main : "index.js";
        const field = json.browser;
        const browser = typeof field === "string" ? [[main, field]] : typeof field === "object" && field !== null ? Object.entries(field) : [];
        const info = { dir, main, browser };
        for (const seen of visited) packages.set(seen, info);
        return info;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) {
      for (const seen of visited) packages.set(seen, void 0);
      return void 0;
    }
    dir = parent;
  }
}
function forms(path) {
  return [path, `${path}.js`, `${path}.json`, join(path, "index.js")];
}
const fileKeys = /* @__PURE__ */ new Map();
function isFileKey(info, key) {
  if (key.startsWith(".") || isAbsolutePath(key)) return true;
  if (key.replace(/^\.\//, "") === info.main.replace(/^\.\//, "")) return true;
  if (!key.includes("/")) return false;
  const id = `${info.dir}\0${key}`;
  let known = fileKeys.get(id);
  if (known === void 0) {
    known = resolveFile(resolve(info.dir, key)) !== void 0;
    fileKeys.set(id, known);
  }
  return known;
}
function browserRule(info, wanted) {
  for (const [key, value] of info.browser) {
    if (isFileKey(info, key)) {
      if (forms(resolve(info.dir, key)).includes(wanted)) return value === false ? false : resolve(info.dir, value);
    } else if (key === wanted) {
      return value === false ? false : value.startsWith(".") ? resolve(info.dir, value) : value;
    }
  }
  return void 0;
}
let shimPackageDirs;
function shimPackages() {
  if (shimPackageDirs !== void 0) return shimPackageDirs;
  const seen = /* @__PURE__ */ new Set();
  const visit = (names, dir) => {
    for (const name of names) {
      const found = installedAt(name, dir);
      if (found === void 0 || seen.has(found)) continue;
      seen.add(found);
      visit(Object.keys(JSON.parse(readFileSync(join(found, "package.json"), "utf8")).dependencies ?? {}), found);
    }
  };
  const root = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"));
  visit(root.orivon?.shimPackages ?? [], HERE);
  shimPackageDirs = seen;
  return seen;
}
function isShimTree(file) {
  if (file.startsWith(SHIM_DIR)) return true;
  const dirs = shimPackages();
  if (!Array.from(dirs).some((dir) => file.startsWith(`${dir}${sep}`))) return false;
  const owner = packageOf(file);
  return owner !== void 0 && dirs.has(owner.dir);
}
function packageName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0] ?? specifier;
}
function resolveFile(absolute) {
  return forms(absolute).find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
}
function locateInstalled(specifier, importerDir) {
  const dir = installedAt(packageName(specifier), importerDir);
  if (dir === void 0) return void 0;
  const info = packageOf(join(dir, "package.json"));
  if (info === void 0) return void 0;
  const subpath = specifier.slice(packageName(specifier).length + 1);
  if (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).exports !== void 0) return { info, file: void 0 };
  return { info, file: resolveFile(resolve(dir, subpath === "" ? info.main : subpath)) };
}
async function resolveBrowserField(build, args) {
  const from = packageOf(args.importer);
  const isRelative = args.path.startsWith(".") || args.path.startsWith("/");
  let request = args.path;
  if (from !== void 0 && from.browser.length > 0) {
    const rule2 = browserRule(from, isRelative ? resolve(dirname(args.importer), request) : request);
    const wanted = isRelative ? resolveFile(resolve(dirname(args.importer), request)) : void 0;
    const byFile = wanted === void 0 ? void 0 : browserRule(from, wanted);
    const found = rule2 ?? byFile;
    if (found === false) return { path: EMPTY_MODULE };
    if (found !== void 0) request = found;
  }
  if (request !== args.path) {
    const mapped2 = isAbsolutePath(request) ? resolveFile(request) : void 0;
    if (mapped2 !== void 0) return { path: mapped2 };
    return await nestedResolve(build, request, args);
  }
  if (request.startsWith("node:") || NODE_BUILTINS.has(request)) return void 0;
  let target;
  if (isRelative) {
    const file = resolveFile(resolve(dirname(args.importer), request));
    target = from === void 0 || file === void 0 ? void 0 : { info: from, file };
  } else {
    target = locateInstalled(request, dirname(args.importer));
    if (target !== void 0 && target.file === void 0 && target.info.browser.length > 0) return await viaEsbuild(build, args);
  }
  if (target?.file === void 0) return void 0;
  const rule = browserRule(target.info, target.file);
  if (rule === void 0) return void 0;
  if (rule === false) return { path: EMPTY_MODULE };
  const mapped = resolveFile(rule);
  return mapped === void 0 ? void 0 : { path: mapped };
}
function isAbsolutePath(path) {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
}
async function nestedResolve(build, request, args) {
  const options = { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: PACKAGE_RESOLVE_MARK };
  const found = await build.resolve(request, options);
  if (found.errors.length > 0) return { errors: found.errors };
  if (found.external || !isShimTree(found.path)) return { path: found.path };
  const owner = packageOf(found.path);
  const rule = owner === void 0 ? void 0 : browserRule(owner, found.path);
  if (rule === false) return { path: EMPTY_MODULE };
  if (typeof rule === "string") {
    const mapped = resolveFile(rule);
    if (mapped !== void 0) return { path: mapped };
  }
  return { path: found.path };
}
async function viaEsbuild(build, args) {
  return await nestedResolve(build, args.path, args);
}
function orivonShimPlugin() {
  return {
    name: "orivon-shim",
    setup(build) {
      const specifiers = new Set(TABLE.entries.map((entry) => entry.specifier));
      const packageRows = {};
      build.onResolve({ filter: /^(orivon-node-shim\/sqlite-ready|@sqlite\.org\/sqlite-wasm)$/ }, (args) => {
        const shimPath = SHIM_SUBPATHS[args.path];
        return { path: shimPath ?? sqliteEngine(), pluginData: PLUGIN_RESOLVED };
      });
      build.onResolve({ filter: /^better-sqlite3$/ }, (args) => {
        const path = PACKAGE_REPLACEMENTS[args.path];
        return args.kind === "require-call" ? requireWrapper(path) : { path, pluginData: PLUGIN_RESOLVED };
      });
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.pluginData === PACKAGE_RESOLVE_MARK || !isShimTree(args.importer)) return void 0;
        return await resolveBrowserField(build, args);
      });
      for (const entry of TABLE.entries) {
        const escaped = entry.specifier.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
        build.onResolve({ filter: new RegExp(entry.prefixOnly === true ? `^node:${escaped}$` : `^(?:node:)?${escaped}$`) }, async (args) => {
          if (args.pluginData === PACKAGE_RESOLVE_MARK) return void 0;
          if (entry.kind === "local") {
            const path = join(SHIM_DIR, entry.implementation.replace(/\.js$/, ".ts"));
            return args.kind === "require-call" ? requireWrapper(path) : { path, pluginData: PLUGIN_RESOLVED };
          }
          packageRows[entry.specifier] ??= build.resolve(packageRequest(entry.implementation), { kind: args.kind, resolveDir: shimPackageDir(entry.implementation), pluginData: PACKAGE_RESOLVE_MARK });
          const resolved = await packageRows[entry.specifier];
          return resolved.errors.length > 0 ? { errors: resolved.errors } : { path: resolved.path };
        });
      }
      const sourcemap = build.initialOptions.sourcemap === void 0 || build.initialOptions.sourcemap === false ? false : "inline";
      build.onLoad({ filter: /\.[cm]?ts$/, namespace: "file" }, async (args) => {
        if (!realpathSync(args.path).startsWith(PACKAGE_SOURCES)) return void 0;
        const source = readFileSync(args.path, "utf8");
        if (IS_CHECKOUT || args.pluginData === PLUGIN_RESOLVED) return { contents: withNotice(source), loader: "ts" };
        try {
          const { code } = await build.esbuild.transform(source, { loader: "ts", tsconfigRaw: shimTsconfigRaw, sourcefile: args.path, sourcemap });
          return { contents: withNotice(code), loader: "js" };
        } catch (failure) {
          const errors = failure.errors;
          if (errors === void 0) throw failure;
          return { errors };
        }
      });
      build.onLoad({ filter: /.*/, namespace: REQUIRE_NAMESPACE }, (args) => ({
        contents: `import * as namespace from ${JSON.stringify(args.pluginData)}
const shaped = namespace.default
module.exports = (typeof shaped === 'function' || (typeof shaped === 'object' && shaped !== null)) ? shaped : Object.assign({ __esModule: true }, namespace)
`,
        loader: "js",
        resolveDir: SHIM_DIR
      }));
      build.onResolve({ filter: /^(?:node:|[a-z_])/ }, (args) => {
        if (args.pluginData === PACKAGE_RESOLVE_MARK) return void 0;
        const bare = args.path.replace(/^node:/, "");
        if (specifiers.has(bare) || !(args.path.startsWith("node:") || NODE_BUILTINS.has(args.path))) return void 0;
        return {
          errors: [{
            text: `'${args.path}' is a Node builtin the Orivon shim has no module for (imported from ${args.importer === "" ? "the entry point" : args.importer}); see src/shim/module-map.ts`
          }]
        };
      });
    }
  };
}
export {
  browserRule,
  orivonShimPlugin,
  packageOf,
  shimAssets,
  shimTsconfigRaw,
  virtualRoot
};
