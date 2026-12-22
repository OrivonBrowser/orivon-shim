// Generated from esbuild-plugin.ts and the files it imports, which hold the comments, by tests/plugin-js.test.ts (ORIVON_WRITE_PLUGIN_JS=1). Do not edit.
// esbuild-plugin.ts
import { existsSync, readFileSync as readFileSync4, realpathSync as realpathSync4, statSync } from "node:fs";
import { builtinModules as builtinModules2, createRequire as createRequire3 } from "node:module";
import { dirname as dirname4, join as join2, relative as relative2, resolve as resolve3, sep as sep2 } from "node:path";
import { fileURLToPath as fileURLToPath3 } from "node:url";

// context-transform.ts
function mayCarry(code) {
  return /\b(?:async|await)\b|\bnew Promise\b/.test(code);
}
function skip(code, i) {
  for (; ; ) {
    const ch = code[i];
    if (ch !== void 0 && /\s/.test(ch)) i++;
    else if (ch === "/" && code[i + 1] === "*") i = code.indexOf("*/", i + 2) + 2;
    else if (ch === "/" && code[i + 1] === "/") {
      while (i < code.length && !/[\n\r\u2028\u2029]/.test(code[i])) i++;
    } else return i;
  }
}
function closers(code, i, stop, keep = 0) {
  let last = i;
  const ends = [];
  while ((i = skip(code, i)) < stop && code[i] === ")") ends.push(++i);
  if (ends.length > keep) last = ends[ends.length - 1 - keep];
  return last;
}
var isFunction = (node) => node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression";
var childrenOf = (node) => {
  const out = [];
  for (const key in node) {
    if (key === "type" || key === "start" || key === "end") continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) if (typeof item?.type === "string") out.push(item);
    } else if (typeof value?.type === "string") out.push(value);
  }
  return out;
};
function scan(node, found) {
  if (isFunction(node)) return;
  if (node.type === "AwaitExpression" || node.type === "YieldExpression" || node.type === "ForOfStatement" && node.await === true) found.waits = true;
  if (node.type === "VariableDeclaration" && node.kind === "await using") found.using = true;
  for (const child of childrenOf(node)) scan(child, found);
}
function patternNames(pattern, into) {
  if (pattern === null) return;
  if (pattern.type === "Identifier") into.push(pattern.name);
  else if (pattern.type === "RestElement") patternNames(pattern.argument, into);
  else if (pattern.type === "AssignmentPattern") patternNames(pattern.left, into);
  else if (pattern.type === "ArrayPattern") for (const element of pattern.elements) patternNames(element, into);
  else if (pattern.type === "ObjectPattern") for (const property of pattern.properties) patternNames(property.type === "RestElement" ? property : property.value, into);
}
function varNames(node, into) {
  if (isFunction(node)) return;
  if (node.type === "VariableDeclaration" && node.kind === "var") for (const declaration of node.declarations) patternNames(declaration.id, into);
  for (const child of childrenOf(node)) varNames(child, into);
}
function clashes(body) {
  const functions = body.filter((statement) => statement.type === "FunctionDeclaration").map((statement) => statement.id.name);
  if (functions.length === 0) return false;
  const vars = [];
  for (const statement of body) varNames(statement, vars);
  return new Set(functions).size !== functions.length || functions.some((name) => vars.includes(name));
}
var PLAIN = /* @__PURE__ */ new Set(["Literal", "TemplateLiteral", "ArrayExpression", "UnaryExpression", "BinaryExpression", "UpdateExpression", "ArrowFunctionExpression", "AwaitExpression"]);
var directivesEnd = (body, from) => {
  let end = from;
  for (const statement of body) {
    if (statement.type === "ExpressionStatement" && statement.directive !== void 0) end = statement.end;
    else break;
  }
  return end;
};
function transform(code, parse) {
  if (!mayCarry(code) || code.includes("$os$")) return void 0;
  const options = { ecmaVersion: "latest", allowHashBang: true, allowReturnOutsideFunction: true };
  let ast;
  try {
    ast = parse(code, { ...options, sourceType: "module" });
  } catch {
    ast = parse(code, { ...options, sourceType: "script" });
  }
  const at = [];
  const open = (pos, text) => {
    at.push({ pos, text, side: 1, order: at.length });
  };
  const close = (pos, text) => {
    at.push({ pos, text, side: 0, order: -at.length });
  };
  const loops = /* @__PURE__ */ new Set();
  const walkChildren = (node, fn) => {
    for (const child of childrenOf(node)) walk(child, fn);
  };
  function walkFunction(node) {
    if (node.async !== true) {
      const inner2 = { state: false };
      walkChildren(node, inner2);
      return;
    }
    const found = {};
    scan(node.body, found);
    const block = node.body.type === "BlockStatement";
    const empty = block && node.body.body.every((statement) => statement.directive !== void 0);
    const unsafe = found.using === true || block && clashes(node.body.body);
    const state = (found.waits === true || node.generator === true) && !unsafe && !empty;
    const inner = { state, async: true, generator: node.generator === true, returns: !unsafe };
    for (const param of node.params) walk(param, { state: false });
    if (block) {
      if (state) {
        const from = directivesEnd(node.body.body, node.body.start + 1);
        open(from, (from > node.body.start + 1 ? ";" : "") + "const $os$=$oc$.n();try{");
        close(node.body.end - 1, "}catch($oe$){throw $oc$.k($oe$,$os$)}finally{$oc$.e($os$)}");
      }
      walk(node.body, inner);
      return;
    }
    let arrow = node.params.length > 0 ? node.params[node.params.length - 1].end : node.start;
    for (arrow = code.indexOf("=>", arrow); ; arrow = code.indexOf("=>", arrow + 2)) {
      if (arrow === -1) throw new Error("no arrow");
      let i = skip(code, arrow + 2);
      while (i < node.body.start && code[i] === "(") i = skip(code, i + 1);
      if (i === node.body.start) break;
    }
    const plain = PLAIN.has(node.body.type);
    const [before, after] = plain ? ["", ""] : ["$oc$.t(", ")"];
    if (state) {
      open(arrow + 2, `{const $os$=$oc$.n();try{return ${before}`);
      close(node.end, `${after}}catch($oe$){throw $oc$.k($oe$,$os$)}finally{$oc$.e($os$)}}`);
    } else if (!plain && inner.returns === true) {
      open(arrow + 2, before);
      close(node.end, after);
    }
    walk(node.body, inner);
  }
  function walk(node, fn) {
    switch (node.type) {
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        walkFunction(node);
        return;
      case "PropertyDefinition":
      case "StaticBlock": {
        if (node.computed === true) walk(node.key, fn);
        const inner = { state: false };
        if (node.type === "StaticBlock") walkChildren(node, inner);
        else if (node.value !== null) walk(node.value, inner);
        return;
      }
      case "AwaitExpression":
        if (fn.state) {
          open(node.start, "$oc$.r(");
          open(node.start + 5, " $oc$.a(");
          close(node.end, ",$os$),$os$)");
        }
        break;
      case "YieldExpression":
        if (fn.state) {
          const delegate = node.delegate === true;
          const after = delegate ? skip(code, node.start + 5) + 1 : node.start + 5;
          open(node.start, delegate ? "$oc$.r(" : "$oc$.y(");
          if (node.argument === null) open(after, " $oc$.a(void 0,$os$),$os$)");
          else {
            open(after, delegate ? " $oc$.f(" : " $oc$.a(");
            close(node.end, ",$os$),$os$)");
          }
        }
        break;
      case "ReturnStatement":
        if (node.argument !== null && fn.async === true && fn.returns === true && (fn.generator === true ? fn.state : !PLAIN.has(node.argument.type))) {
          const end = closers(code, node.argument.end, node.end);
          const many = node.argument.type === "SequenceExpression";
          open(node.start + 6, (fn.generator === true ? " $oc$.a(" : " $oc$.t(") + (many ? "(" : ""));
          close(end, (many ? ")" : "") + (fn.generator === true ? ",$os$)" : ")"));
        }
        break;
      case "NewExpression":
        if (node.callee.type === "Identifier" && node.callee.name === "Promise" && node.arguments.length === 1 && node.arguments[0].type !== "SpreadElement") {
          open(node.arguments[0].start, "$oc$.x(");
          close(node.arguments[0].end, ")");
        }
        break;
      case "TryStatement":
        if (fn.state) {
          if (node.handler !== null) open(node.handler.body.start + 1, "$oc$.c($os$);");
          if (node.finalizer !== null) open(node.finalizer.start + 1, "$oc$.c($os$);");
        }
        break;
      case "LabeledStatement":
      case "ForOfStatement": {
        let loop = node;
        while (loop.type === "LabeledStatement") loop = loop.body;
        if (!fn.state || loop.type !== "ForOfStatement" || loop.await !== true || loops.has(loop)) break;
        loops.add(loop);
        open(node.start, "try{");
        close(node.end, "}finally{$oc$.c($os$)}");
        const of = skip(code, closers(code, loop.left.end, loop.right.start));
        open(of + 2, " $oc$.f(");
        close(closers(code, loop.right.end, loop.body.start, 1), ",$os$)");
        if (loop.body.type === "BlockStatement") open(loop.body.start + 1, "$oc$.c($os$);");
        else {
          open(loop.body.start, "{$oc$.c($os$);");
          close(loop.body.end, "}");
        }
        break;
      }
    }
    walkChildren(node, fn);
  }
  const top = {};
  for (const statement of ast.body) scan(statement, top);
  const module = ast.sourceType === "module" && top.waits === true && top.using !== true;
  if (module) {
    open(directivesEnd(ast.body, ast.body[0].start), ";const $os$=$oc$.n();");
    close(ast.body[ast.body.length - 1].end, ";$oc$.e($os$);");
  }
  for (const statement of ast.body) walk(statement, { state: module });
  if (at.length === 0) return void 0;
  at.sort((a, b) => a.pos - b.pos || a.side - b.side || a.order - b.order);
  const insertions = at.map(({ pos, text }) => [pos, text]);
  return { code: insert(code, insertions), insertions };
}
function insert(text, insertions) {
  const parts = [];
  let from = 0;
  for (const [pos, added] of insertions) {
    parts.push(text.slice(from, pos), added);
    from = pos;
  }
  parts.push(text.slice(from));
  return parts.join("");
}
var BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function encode(value) {
  let rest = value < 0 ? -value << 1 | 1 : value << 1;
  let out = "";
  do {
    let digit = rest & 31;
    rest >>>= 5;
    if (rest > 0) digit |= 32;
    out += BASE64[digit];
  } while (rest > 0);
  return out;
}
function column(segment) {
  let i = 0;
  let shift = 0;
  let value = 0;
  let digit;
  do {
    digit = BASE64.indexOf(segment[i++]);
    value |= (digit & 31) << shift;
    shift += 5;
  } while ((digit & 32) !== 0);
  return [(value & 1) !== 0 ? -(value >>> 1) : value >>> 1, segment.slice(i)];
}
function lineStarts(text) {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}
function byLine(text, insertions) {
  const starts = lineStarts(text);
  const lines = starts.map(() => []);
  let line = 0;
  for (const [pos, added] of insertions) {
    while (line + 1 < starts.length && starts[line + 1] <= pos) line++;
    lines[line].push([pos - starts[line], added.length]);
  }
  return lines;
}
function shiftMappings(mappings, text, insertions) {
  const lines = byLine(text, insertions);
  return mappings.split(";").map((line, n) => {
    const here = lines[n] ?? [];
    if (here.length === 0 || line === "") return line;
    let old = 0;
    let made = 0;
    let j = 0;
    let moved = 0;
    return line.split(",").map((segment) => {
      const [delta, rest] = column(segment);
      old += delta;
      while (j < here.length && here[j][0] <= old) moved += here[j++][1];
      const out = encode(old + moved - made) + rest;
      made = old + moved;
      return out;
    }).join(",");
  }).join(";");
}
function ownMappings(text, insertions) {
  const lines = byLine(text, insertions);
  let sourceLine = 0;
  let sourceColumn = 0;
  return lines.map((here, n) => {
    let generated = 0;
    let added = 0;
    let out = "";
    for (const [at, length] of [[0, 0], ...here]) {
      added += length;
      const mapped = at + added;
      out += `${out === "" ? "" : ","}${encode(mapped - generated)}A${encode(n - sourceLine)}${encode(at - sourceColumn)}`;
      generated = mapped;
      sourceLine = n;
      sourceColumn = at;
    }
    return out;
  }).join(";");
}

// source-pass.ts
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { extname } from "node:path";
var SOURCE_LOADERS = { ".js": "js", ".cjs": "js", ".mjs": "js", ".jsx": "jsx", ".ts": "ts", ".cts": "ts", ".mts": "ts", ".tsx": "tsx" };
var PROLOGUE = /^(?:#![^\n]*\n)?(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*(?:(['"])use strict\1;?)?/;
function afterPrologue(source, code) {
  const prologue = PROLOGUE.exec(source)?.[0] ?? "";
  return `${prologue}${/['"]$/.test(prologue) ? ";" : ""}${code}${source.slice(prologue.length)}`;
}
function loadAcorn() {
  return createRequire(import.meta.url)("acorn");
}
function registerSourcePass(build, packageSources, steps) {
  if (steps.length === 0) return;
  build.onLoad({ filter: /\.(?:[cm]?[jt]s|[jt]sx)$/, namespace: "file" }, async (args) => {
    const extension = extname(args.path);
    const first = build.initialOptions.loader?.[extension] ?? SOURCE_LOADERS[extension];
    if (first === void 0 || !Object.values(SOURCE_LOADERS).includes(first)) return void 0;
    let loader = first;
    const source = readFileSync(args.path, "utf8");
    let contents = source;
    let own;
    for (const step of steps) {
      if (!step.wants(contents, args.path)) continue;
      own ??= realpathSync(args.path).startsWith(packageSources);
      if (own) return void 0;
      const changed = await step.apply(contents, args.path, loader);
      if (typeof changed === "string") contents = changed;
      else if (changed !== void 0) ({ contents, loader } = changed);
    }
    return contents === source && loader === first ? void 0 : { contents, loader, watchFiles: [args.path] };
  });
}

// carry-mapped.ts
function headOf(source) {
  const acorn = loadAcorn();
  let program;
  let module = false;
  try {
    program = acorn.parse(source, { ecmaVersion: "latest", sourceType: "script", allowHashBang: true, allowReturnOutsideFunction: true });
  } catch {
    program = acorn.parse(source, { ecmaVersion: "latest", sourceType: "module", allowHashBang: true });
    module = true;
  }
  let at = source.startsWith("#!") ? source.indexOf("\n") + 1 : 0;
  if (!module) {
    for (const statement of program.body) {
      if (statement.type !== "ExpressionStatement" || statement.directive === void 0) break;
      at = statement.end;
    }
  }
  return { at, module };
}
function carryMapped(source, options) {
  if (!mayCarry(source)) return void 0;
  const done = transform(source, loadAcorn().parse);
  if (done === void 0) return void 0;
  const head = headOf(source);
  const request = JSON.stringify(options.carrier);
  const load = head.module || options.scripts === void 0 ? [head.at, `import ${request};`] : [head.at, head.at === 0 || source.startsWith("#!") ? `require(${request});` : `;require(${request});`];
  const after = done.insertions.findIndex(([pos]) => pos >= head.at);
  const insertions = after === -1 ? [...done.insertions, load] : [...done.insertions.slice(0, after), load, ...done.insertions.slice(after)];
  const mappings = options.mappings === void 0 ? ownMappings(source, insertions) : shiftMappings(options.mappings, source, insertions);
  return { code: insert(source, insertions), mappings };
}

// context-step.ts
import { readFileSync as readFileSync2, realpathSync as realpathSync2 } from "node:fs";
import { builtinModules, createRequire as createRequire2 } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
var INJECTED = "orivon-shim-context";
var EMPTY_NAMESPACE = "orivon-shim-no-context";
var CARRIER = fileURLToPath(new URL("../async-context/carrier.ts", import.meta.url));
var CARRIER_FOLDER = `${dirname(CARRIER)}${sep}`;
var CONTEXT_MODULE = /^(?:node:)?(?:async_hooks|domain|test)$/;
var CONTEXT_WORDS = /\b(?:promiseHooks|EventEmitterAsyncResource)\b/;
var PLUGIN_ONLY = /^(?:electron|better-sqlite3|@electron\/remote\/main|@sqlite\.org\/sqlite-wasm|orivon-node-shim\/.*)$/;
var BUILTINS = new Set(builtinModules);
var loadAmaro = () => createRequire2(import.meta.url)("amaro");
var MAP_COMMENT = /\/\/[#@] sourceMappingURL=([^\s'"]+)[ \t]*(?=\r?\n?\s*$)/;
function mapOf(text, file) {
  const url = MAP_COMMENT.exec(text)?.[1];
  if (url === void 0) return void 0;
  try {
    const inline = /^data:application\/json[^,]*?(;base64)?,(.*)$/.exec(url);
    const json = inline === null ? readFileSync2(resolve(dirname(file), decodeURIComponent(url)), "utf8") : inline[1] === void 0 ? decodeURIComponent(inline[2]) : Buffer.from(inline[2], "base64").toString("utf8");
    return JSON.parse(json);
  } catch {
    return void 0;
  }
}
function withMap(read, made, insertions, file) {
  const own = mapOf(read, file);
  const map = own === void 0 ? { version: 3, sources: [file.split(sep).join("/")], sourcesContent: [read], names: [], mappings: ownMappings(read, insertions) } : { ...own, mappings: shiftMappings(own.mappings, read, insertions) };
  const comment = `//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString("base64")}`;
  return MAP_COMMENT.test(made) ? made.replace(MAP_COMMENT, () => comment) : `${made}
${comment}
`;
}
function carried(code, file, maps) {
  const done = transform(code, loadAcorn().parse);
  if (done === void 0) return void 0;
  return maps ? withMap(code, done.code, done.insertions, file) : done.code;
}
var handedOver = /* @__PURE__ */ new Set();
var realPath = (file) => {
  try {
    return realpathSync2(file);
  } catch {
    return file;
  }
};
function carryContext(source, file) {
  handedOver.add(realPath(file));
  if (!mayCarry(source)) return source;
  let read = source;
  if (/\.[cm]?ts$/.test(file)) read = loadAmaro().transformSync(source, { mode: "strip-only" }).code;
  const done = transform(read, loadAcorn().parse);
  return done === void 0 ? source : insert(source, done.insertions);
}
function registerContext(build, asked, packageSources, shimNames, isShimPlugin) {
  if (asked === false) return { step: void 0, shimFile: async (code) => code };
  const maps = () => build.initialOptions.sourcemap !== void 0 && build.initialOptions.sourcemap !== false;
  let needed;
  const isNeeded = async () => await (needed ??= asked === true ? Promise.resolve(true) : scan2(build, shimNames, isShimPlugin));
  const seen = /* @__PURE__ */ new Set();
  const unread = /* @__PURE__ */ new Set();
  build.onStart(() => {
    needed = void 0;
    seen.clear();
    unread.clear();
  });
  if (build.initialOptions.bundle === true) {
    build.initialOptions.inject = [...build.initialOptions.inject ?? [], INJECTED];
    build.onResolve({ filter: new RegExp(`^${INJECTED}$`) }, async () => await isNeeded() ? { path: CARRIER } : { path: INJECTED, namespace: EMPTY_NAMESPACE, sideEffects: false });
    build.onLoad({ filter: /.*/, namespace: EMPTY_NAMESPACE }, () => ({ contents: "", loader: "js" }));
    build.initialOptions.metafile = true;
  }
  build.onEnd(async (result) => {
    if (result.metafile === void 0 || needed === void 0 || !await needed) return void 0;
    const root = build.initialOptions.absWorkingDir ?? process.cwd();
    const missed = [];
    for (const input of Object.keys(result.metafile.inputs)) {
      if (!/\.(?:[cm]?[jt]s|[jt]sx)$/.test(input)) continue;
      const file = join(root, input);
      let real;
      let source;
      try {
        real = realpathSync2(file);
        source = readFileSync2(real, "utf8");
      } catch {
        continue;
      }
      if (real.startsWith(packageSources) || !/\bawait\b/.test(source) || source.includes("$os$")) continue;
      if (!seen.has(real) && !handedOver.has(real) || unread.has(real)) missed.push(input);
    }
    if (missed.length === 0) return void 0;
    return { warnings: [{ text: `AsyncLocalStorage does not follow an await in these files, which another plugin loaded or the shim could not parse (hand them to carryContext from @orivon/shim/plugin): ${missed.sort().join(", ")}` }] };
  });
  const step = {
    wants: mayCarry,
    async apply(source, file, loader) {
      seen.add(file);
      if (!await isNeeded()) return void 0;
      try {
        if (loader === "js") return carried(source, file, maps());
        if (loader === "ts") {
          let blanked;
          try {
            blanked = loadAmaro().transformSync(source, { mode: "strip-only" }).code;
          } catch {
            blanked = void 0;
          }
          if (blanked !== void 0) {
            const done = transform(blanked, loadAcorn().parse);
            if (done === void 0) return void 0;
            const made2 = insert(source, done.insertions);
            return maps() ? withMap(source, made2, done.insertions, file) : made2;
          }
        }
        const code = await compile(build, source, file, loader, maps());
        const made = carried(code, file, maps());
        return made === void 0 ? void 0 : { contents: made, loader: "js" };
      } catch {
        unread.add(file);
        return void 0;
      }
    }
  };
  return {
    step,
    async shimFile(code, file) {
      if (file.startsWith(CARRIER_FOLDER) || !mayCarry(code) || !await isNeeded()) return code;
      return carried(code, file, maps()) ?? code;
    }
  };
}
async function compile(build, source, file, loader, maps) {
  const { jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev, jsxSideEffects, tsconfig, tsconfigRaw, target, absWorkingDir } = build.initialOptions;
  const given = Object.fromEntries(Object.entries({ jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev, jsxSideEffects, tsconfig, tsconfigRaw, target, absWorkingDir }).filter(([, value]) => value !== void 0));
  const one = await build.esbuild.build({
    ...given,
    entryPoints: [file],
    bundle: false,
    write: false,
    sourcemap: maps ? "inline" : false,
    logLevel: "silent",
    plugins: [{ name: "orivon-shim-compile", setup(b) {
      b.onLoad({ filter: /.*/ }, () => ({ contents: source, loader }));
    } }]
  });
  return one.outputFiles[0].text;
}
async function scan2(build, shimNames, isShimPlugin) {
  const { inject: _inject, plugins = [], ...options } = build.initialOptions;
  let needed = false;
  const quiet = () => {
  };
  const others = plugins.filter((plugin) => !isShimPlugin(plugin)).map((plugin) => ({
    name: plugin.name,
    setup: (b) => plugin.setup(new Proxy(b, { get: (target, key) => key === "onEnd" || key === "onStart" || key === "onDispose" ? quiet : target[key] }))
  }));
  const look = {
    name: "orivon-shim-scan",
    setup(b) {
      b.onResolve({ filter: /^[^./]/ }, ({ path }) => {
        if (CONTEXT_MODULE.test(path) && (path.startsWith("node:") || path !== "test")) needed = true;
        return path.startsWith("node:") || BUILTINS.has(path) || shimNames.has(path) || PLUGIN_ONLY.test(path) ? { path, external: true } : void 0;
      });
      b.onLoad({ filter: /\.node$/ }, () => ({ contents: "" }));
      b.onLoad({ filter: /\.(?:[cm]?[jt]s|[jt]sx)$/, namespace: "file" }, ({ path }) => {
        const source = readFileSync2(path, "utf8");
        if (CONTEXT_WORDS.test(source) || source.includes("getBuiltinModule") && source.includes("async_hooks")) needed = true;
        return void 0;
      });
    }
  };
  try {
    await build.esbuild.build({ ...options, plugins: [look, ...others], bundle: true, write: false, sourcemap: false, minify: false, metafile: false, treeShaking: false, splitting: false, logLevel: "silent", ...options.outfile === void 0 && options.outdir === void 0 ? { outdir: "orivon-shim-scan" } : {} });
  } catch {
    return true;
  }
  return needed;
}

// plugin-options.ts
import { readFileSync as readFileSync3, realpathSync as realpathSync3 } from "node:fs";
import { basename, dirname as dirname3, relative, resolve as resolve2 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";

// runtime-imports.ts
import { dirname as dirname2 } from "node:path";
var BEFORE_EXPRESSION = /* @__PURE__ */ new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
var PUNCT = /\?\.|\.\.\.|=>|\+\+|--|\?\?|[{}()[\].,;:?+\-*/%=<>!&|^~@#]/y;
var NAME = /[\p{ID_Start}$_\\][\p{ID_Continue}$\u200c\u200d\\]*/uy;
var NUMBER = /\.?\d[\w.]*/y;
function stringEnd(source, at) {
  const quote = source[at];
  for (let i = at + 1; i < source.length; i += 1) {
    if (source[i] === "\\") i += 1;
    else if (source[i] === quote) return i + 1;
    else if (source[i] === "\n") return i;
  }
  return source.length;
}
function regexEnd(source, at) {
  let inClass = false;
  for (let i = at + 1; i < source.length && source[i] !== "\n"; i += 1) {
    if (source[i] === "\\") i += 1;
    else if (inClass) inClass = source[i] !== "]";
    else if (source[i] === "[") inClass = true;
    else if (source[i] === "/") return i + 1;
  }
  return void 0;
}
function tokenize(source) {
  const tokens = [];
  const braces = [];
  let at = source.startsWith("#!") ? source.indexOf("\n") + 1 || source.length : 0;
  const push = (type, end) => {
    tokens.push({ type, text: source.slice(at, end), start: at, end });
    at = end;
  };
  const template = (from, opening) => {
    for (let i = from; i < source.length; i += 1) {
      if (source[i] === "\\") {
        i += 1;
      } else if (source[i] === "`") {
        push(opening ? "string" : "tail", i + 1);
        return;
      } else if (source[i] === "$" && source[i + 1] === "{") {
        braces.push(true);
        push(opening ? "head" : "middle", i + 2);
        return;
      }
    }
    push("other", source.length);
  };
  const match = (pattern) => {
    pattern.lastIndex = at;
    return pattern.test(source) ? pattern.lastIndex : void 0;
  };
  while (at < source.length) {
    const char = source[at];
    if (/\s/.test(char)) {
      at += 1;
    } else if (char === "/" && source[at + 1] === "/") {
      const line = source.indexOf("\n", at);
      at = line === -1 ? source.length : line;
    } else if (char === "/" && source[at + 1] === "*") {
      const close = source.indexOf("*/", at + 2);
      at = close === -1 ? source.length : close + 2;
    } else if (char === '"' || char === "'") {
      push("string", stringEnd(source, at));
    } else if (char === "`") {
      template(at + 1, true);
    } else if (char === "}" && braces.at(-1) === true) {
      braces.pop();
      template(at + 1, false);
    } else if (char === "/") {
      const last = tokens.at(-1);
      const divides = last !== void 0 && (last.type === "string" || last.type === "tail" || last.type === "other" || last.type === "name" && !BEFORE_EXPRESSION.has(last.text) || last.text === ")" || last.text === "]" || last.text === "++" || last.text === "--");
      const end = divides ? void 0 : regexEnd(source, at);
      push(end === void 0 ? "punct" : "other", end ?? at + 1);
    } else {
      const number = match(NUMBER);
      const name = number === void 0 ? match(NAME) : void 0;
      if (number !== void 0) push("other", number);
      else if (name !== void 0) push("name", name);
      else {
        const punct = match(PUNCT);
        if (punct === void 0) {
          push("other", at + 1);
        } else {
          if (source[at] === "{") braces.push(false);
          else if (source[at] === "}") braces.pop();
          push("punct", punct);
        }
      }
    }
  }
  return tokens;
}
function call(tokens, open) {
  let depth = 0;
  let firstEnd;
  let questions = 0;
  let annotated = false;
  for (let i = open; i < tokens.length; i += 1) {
    const { type, text } = tokens[i];
    if (type === "head") depth += 1;
    else if (type === "tail") depth -= 1;
    else if (type !== "punct") continue;
    if (text === "(" || text === "[" || text === "{") depth += 1;
    else if (text === ")" || text === "]" || text === "}") depth -= 1;
    else if (depth === 1 && text === ",") firstEnd ??= i;
    else if (depth === 1 && text === "?") questions += 1;
    else if (depth === 1 && text === ":") {
      if (questions === 0) annotated = true;
      else questions -= 1;
    }
    if (depth === 0) return { close: i, first: tokens.slice(open + 1, firstEnd ?? i), annotated };
  }
  return void 0;
}
var RELATIVE = /^['"`]\.\.?\//;
function esbuildBundles(first) {
  const [head, second] = first;
  if (head === void 0) return true;
  if (first.length === 1 && head.type === "string") return true;
  if (RELATIVE.test(head.text) && (head.type === "head" || head.type === "string" && second?.text === "+")) return true;
  const question = first.findIndex((token) => token.text === "?");
  return question !== -1 && first.length === question + 4 && first[question + 1]?.type === "string" && first[question + 2]?.text === ":" && first[question + 3]?.type === "string";
}
var LOADER = '(s,o)=>import("node:module").then((m)=>m.default[Symbol.for("orivon.module.import")]((a,b)=>{const t=b?.with?.type;return t==="json"?import(a,{with:{type:"json"}}):t==="css"?import(a,{with:{type:"css"}}):import(a)},s,o))';
var OPEN = `Reflect.apply(${LOADER},void 0,[`;
var CLOSE = "])";
function importChanges(source, tokens) {
  const changes = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.text !== "import" || tokens[i + 1]?.text !== "(") continue;
    const before = tokens[i - 1]?.text;
    if (before === "." || before === "?.") continue;
    const found = call(tokens, i + 1);
    if (found === void 0 || found.annotated || tokens[found.close + 1]?.text === "{") continue;
    if (esbuildBundles(found.first)) continue;
    const open = tokens[i + 1];
    const close = tokens[found.close];
    const gap = source.slice(token.start, open.end).replace(/[^\n]/g, "");
    changes.push({ start: token.start, end: open.end, text: `${OPEN}${gap}` }, { start: close.start, end: close.end, text: CLOSE });
  }
  return changes;
}
async function registerChanges(build, tokens, file) {
  if (!tokens.some((token) => token.type === "string" && /^['"](?:node:)?module['"]$/.test(token.text))) return [];
  const changes = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i]?.text !== "register" || tokens[i + 1]?.text !== "(") continue;
    const literal = tokens[i + 2];
    const after = tokens[i + 3]?.text;
    if (literal?.type !== "string" || after !== "," && after !== ")" || literal.text.includes("\\")) continue;
    const name = literal.text.slice(1, -1);
    if (name.startsWith("data:")) continue;
    const found = await build.resolve(name, { kind: "dynamic-import", resolveDir: dirname2(file), importer: file });
    if (found.errors.length > 0 || found.external) continue;
    changes.push({ start: literal.start, end: literal.end, text: `((globalThis[Symbol.for("orivon.module.hookModules")]??=new Map()).set(${literal.text},()=>import(${literal.text})),${literal.text})` });
  }
  return changes;
}
function apply(source, changes) {
  let out = "";
  let at = 0;
  for (const change of changes.sort((a, b) => a.start - b.start)) {
    out += source.slice(at, change.start) + change.text;
    at = change.end;
  }
  return out + source.slice(at);
}
var NON_LITERAL_IMPORT = /\bimport\s*(?:\/\*[\s\S]*?\*\/\s*)*\(/;
var REGISTERS = /\bregister\s*\(\s*['"]/;
function runtimeImportStep(build, skips) {
  return {
    wants: (source, file) => (NON_LITERAL_IMPORT.test(source) || REGISTERS.test(source)) && !skips(file),
    apply: async (source, file, loader) => {
      let text = source;
      let compiled;
      if (loader === "jsx" || loader === "tsx") {
        if (!/\bimport\s*\(\s*(?!['"\s])/.test(source)) return void 0;
        const { jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev } = build.initialOptions;
        const settings = Object.fromEntries(Object.entries({ jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev }).filter(([, value]) => value !== void 0));
        text = (await build.esbuild.transform(source, { ...settings, loader, sourcefile: file, sourcemap: "inline", ...jsx === "preserve" ? { jsx: "automatic" } : {} })).code;
        compiled = "js";
      }
      const tokens = tokenize(text);
      const changes = [...importChanges(text, tokens), ...await registerChanges(build, tokens, file)];
      if (changes.length === 0) return void 0;
      const contents = apply(text, changes);
      return compiled === void 0 ? contents : { contents, loader: compiled };
    }
  };
}

// plugin-options.ts
var RUNTIME_GLOBAL = "globalThis.__orivonElectron";
var SHARED_NAMESPACE = "orivon-shim-shared";
var NAMES_NAMESPACE = "orivon-shim-shared-names";
var FREE_NAMESPACE = "orivon-shim-free";
var FREE_PROCESS = "orivon-shim-free-process";
var STAND_IN_NAMESPACE = "orivon-shim-stand-in";
var NEVER_SHARED = /* @__PURE__ */ new Set(["node:sqlite"]);
function registerOptions(build, options, packageSources, shimTree, last = []) {
  const steps = [];
  if (options.dirname !== void 0) steps.push(dirnameStep(build, options.dirname, options.appRoot));
  steps.push(runtimeImportStep(build, shimTree));
  registerSourcePass(build, packageSources, [...steps, ...last]);
  return {
    shared: options.modules === "shared" ? registerShared(build, options.role ?? "page") : void 0,
    standIn: options.standIns === void 0 ? void 0 : registerStandIns(build, options.standIns)
  };
}
function stubSource(specifier) {
  return specifier === "process" ? "module.exports = process\n" : `module.exports = ${RUNTIME_GLOBAL}.runtime.require(${JSON.stringify(specifier)})
`;
}
var SHARED_NAMES = fileURLToPath2(new URL("./shared-names.generated.json", import.meta.url));
function namesSource(specifier, read, none) {
  const from = JSON.stringify(specifier);
  return [
    `export * from ${from}`,
    `export default require(${from})`,
    ...read.length > 0 ? [`export const { ${read.join(", ")} } = require(${from}) ?? {}`] : [],
    ...none.length > 0 ? [`export const ${none.map((name) => `${name} = void 0`).join(", ")}`] : [],
    ""
  ].join("\n");
}
function registerShared(build, role) {
  const inject = build.initialOptions.inject ?? [];
  if (!inject.includes(FREE_PROCESS)) build.initialOptions.inject = [...inject, FREE_PROCESS];
  build.onResolve({ filter: new RegExp(`(?:^|[\\\\/])${FREE_PROCESS}$`) }, () => ({ path: "process", namespace: FREE_NAMESPACE, sideEffects: false }));
  build.onLoad({ filter: /.*/, namespace: FREE_NAMESPACE }, () => ({ contents: `export const process = /* @__PURE__ */ ${RUNTIME_GLOBAL}.runtime.process(${JSON.stringify(role)})
`, loader: "js" }));
  build.onLoad({ filter: /.*/, namespace: SHARED_NAMESPACE }, (args) => ({ contents: stubSource(args.path), loader: "js" }));
  const listed = JSON.parse(readFileSync3(SHARED_NAMES, "utf8"));
  build.onLoad({ filter: /.*/, namespace: NAMES_NAMESPACE }, (args) => ({ contents: namesSource(args.path, listed.read[args.path] ?? [], listed.none[args.path] ?? []), loader: "js" }));
  return (specifier, args) => {
    if (NEVER_SHARED.has(specifier)) return void 0;
    const imported = (args.kind === "import-statement" || args.kind === "dynamic-import") && args.namespace !== NAMES_NAMESPACE;
    const named = Object.hasOwn(listed.read, specifier) || Object.hasOwn(listed.none, specifier);
    return { path: specifier, namespace: imported && named ? NAMES_NAMESPACE : SHARED_NAMESPACE };
  };
}
var SCOPED = ["__dirname", "__filename"];
var PROBES = { __dirname: "__orivon_shim_free_dirname", __filename: "__orivon_shim_free_filename" };
async function freeNames(build, source, loader) {
  const mentioned = SCOPED.filter((name) => source.includes(name));
  if (mentioned.length === 0) return mentioned;
  try {
    const { code } = await build.esbuild.transform(source, { loader, define: PROBES, logLevel: "silent" });
    return mentioned.filter((name) => code.includes(PROBES[name]));
  } catch {
    return mentioned.filter((name) => !new RegExp(`\\b(?:const|let|var|class|function|import)\\b[^;\\n]*\\b${name}\\b`).test(source));
  }
}
function mirrored(appRoot, file) {
  return relative(appRoot, file).split(/[\\/]/).filter((part) => part !== "..").join("/");
}
function dirnameStep(build, mode, appRoot) {
  const given = resolve2(appRoot ?? build.initialOptions.absWorkingDir ?? process.cwd());
  let root = given;
  try {
    root = realpathSync3(given);
  } catch {
  }
  const config = `${RUNTIME_GLOBAL}.env.config`;
  const values = (file) => {
    if (mode === "main-folder") return { __dirname: `${config}.mainDirname`, __filename: `${config}.mainDirname + ${JSON.stringify(`/${basename(file)}`)}` };
    const path = mirrored(root, file);
    const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    return { __dirname: folder === "" ? `${config}.appPath` : `${config}.appPath + ${JSON.stringify(`/${folder}`)}`, __filename: `${config}.appPath + ${JSON.stringify(`/${path}`)}` };
  };
  return {
    // Most files name neither and are left to the build.
    wants: (source) => SCOPED.some((name) => source.includes(name)),
    apply: async (source, file, loader) => {
      const free = await freeNames(build, source, loader);
      if (free.length === 0) return void 0;
      const scope = values(file);
      return afterPrologue(source, `var ${free.map((name) => `${name} = ${scope[name]}`).join(", ")};`);
    }
  };
}
function insidePackage(file) {
  return /[\\/]node_modules[\\/]/.test(file);
}
function lineOf(file, specifier) {
  let text;
  try {
    text = readFileSync3(file, "utf8");
  } catch {
    return 0;
  }
  const at = text.search(new RegExp(`(['"\`])${specifier.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\1`));
  return at === -1 ? 0 : text.slice(0, at).split("\n").length;
}
function registerStandIns(build, list) {
  const seen = /* @__PURE__ */ new Set();
  const standIn = (kind, what, args) => {
    const id = `${kind}\0${args.path}\0${args.importer}`;
    if (!seen.has(id)) {
      seen.add(id);
      list.push({ kind, name: args.path, file: args.importer, line: lineOf(args.importer, args.path) });
    }
    return { path: what, namespace: STAND_IN_NAMESPACE, pluginData: kind };
  };
  build.onStart(() => {
    seen.clear();
    list.length = 0;
  });
  build.onEnd(() => {
    list.sort((a, b) => a.file === b.file ? a.line - b.line || a.name.localeCompare(b.name) : a.file < b.file ? -1 : 1);
  });
  build.onResolve({ filter: /\.node$/ }, (args) => {
    if (args.namespace !== "file" || !insidePackage(args.importer)) return void 0;
    const file = /^\.{1,2}[\\/]/.test(args.path) ? resolve2(dirname3(args.importer), args.path) : args.path;
    const parts = file.split(/[\\/]/);
    return standIn("addon", parts.slice(parts.lastIndexOf("node_modules") + 1).join("/"), args);
  });
  build.onLoad({ filter: /.*/, namespace: STAND_IN_NAMESPACE }, (args) => {
    const message = args.pluginData === "addon" ? `'${args.path}' is a native addon, which a bundle does not hold` : `'${args.path}' is a Node builtin the Orivon shim has no module for`;
    return { contents: `throw Object.assign(new Error(${JSON.stringify(message)}), { code: 'MODULE_NOT_FOUND' })
`, loader: "js" };
  });
  return (args) => insidePackage(args.importer) ? standIn("builtin", args.path, args) : void 0;
}

// esbuild-plugin.ts
var HERE = fileURLToPath3(new URL(".", import.meta.url));
var SHIM_DIR = fileURLToPath3(new URL("../", import.meta.url));
var PACKAGE_ROOT = fileURLToPath3(new URL("../../../", import.meta.url));
var TABLE = JSON.parse(readFileSync4(`${HERE}alias-table.generated.json`, "utf8"));
var virtualRoot = TABLE.virtualRoot;
var shimTsconfigRaw = {
  compilerOptions: { strict: true, target: "ES2023", verbatimModuleSyntax: true }
};
var NOTICE = "/*! @orivon/shim, MIT License. Copyright (c) 2026 Davide Martinico. The full licence text: https://github.com/OrivonBrowser/orivon-shim/blob/main/LICENSE */";
function withNotice(contents) {
  return `${contents}
${NOTICE}
`;
}
var NODE_BUILTINS = new Set(builtinModules2);
var EMPTY_MODULE = `${HERE}empty.cjs`;
var REMOTE_MAIN = "@electron/remote/main";
var REMOTE_MAIN_MODULE = `${HERE}remote-main.cjs`;
var PACKAGE_RESOLVE_MARK = "orivon-shim-package-resolve";
var REQUIRE_NAMESPACE = "orivon-shim-require";
var PACKAGE_SOURCES = `${join2(realpathSync4(PACKAGE_ROOT), "src")}${sep2}`;
var PROBE = "orivon-shim-lookup";
var lookups = /* @__PURE__ */ new Map();
function lookupPaths(fromDir) {
  let found = lookups.get(fromDir);
  if (found === void 0) {
    found = createRequire3(join2(fromDir, "orivon-shim-lookup.js")).resolve.paths(PROBE) ?? [];
    lookups.set(fromDir, found);
  }
  return found;
}
function installedAt(name, fromDir) {
  for (const base of lookupPaths(fromDir)) {
    const candidate = join2(base, name);
    if (existsSync(join2(candidate, "package.json"))) return realpathSync4(candidate);
  }
  return void 0;
}
function shimPackageDir(name) {
  const dir = installedAt(name, HERE);
  if (dir === void 0) throw new Error(`'${name}', a dependency of the Orivon shim, is not installed where Node finds packages from ${HERE}`);
  return dir;
}
function sqliteEngine() {
  return join2(shimPackageDir("@sqlite.org/sqlite-wasm"), "dist", "index.mjs");
}
function wrapperName(file) {
  return relative2(PACKAGE_ROOT, file).split(sep2).join("/");
}
function requireWrapper(file) {
  return { path: wrapperName(file), namespace: REQUIRE_NAMESPACE, pluginData: file };
}
var SHIM_SUBPATHS = {
  "orivon-node-shim/sqlite-ready": join2(SHIM_DIR, "sqlite", "ready.ts")
};
var PACKAGE_REPLACEMENTS = {
  "better-sqlite3": join2(SHIM_DIR, "sqlite", "better-sqlite3.ts")
};
function shimAssets() {
  return [{ name: "sqlite3.wasm", path: join2(shimPackageDir("@sqlite.org/sqlite-wasm"), "dist", "sqlite3.wasm") }];
}
var OWN_TREE_ROWS = {
  "process/": "process",
  "string_decoder/": "string_decoder",
  "readable-stream": "stream"
};
function packageRequest(name) {
  return NODE_BUILTINS.has(name) ? `${name}/` : name;
}
var packages = /* @__PURE__ */ new Map();
function packageOf(file) {
  let dir = dirname4(file);
  const visited = [];
  for (; ; ) {
    const known = packages.get(dir);
    if (known !== void 0 || packages.has(dir)) return known;
    visited.push(dir);
    if (existsSync(join2(dir, "package.json"))) {
      const json = JSON.parse(readFileSync4(join2(dir, "package.json"), "utf8"));
      if (typeof json.name === "string") {
        const main = typeof json.main === "string" ? json.main : "index.js";
        const field = json.browser;
        const browser = typeof field === "string" ? [[main, field]] : typeof field === "object" && field !== null ? Object.entries(field) : [];
        const info = { dir, main, browser };
        for (const seen of visited) packages.set(seen, info);
        return info;
      }
    }
    const parent = dirname4(dir);
    if (parent === dir) {
      for (const seen of visited) packages.set(seen, void 0);
      return void 0;
    }
    dir = parent;
  }
}
function forms(path) {
  return [path, `${path}.js`, `${path}.json`, join2(path, "index.js")];
}
var fileKeys = /* @__PURE__ */ new Map();
function isFileKey(info, key) {
  if (key.startsWith(".") || isAbsolutePath(key)) return true;
  if (key.replace(/^\.\//, "") === info.main.replace(/^\.\//, "")) return true;
  if (!key.includes("/")) return false;
  const id = `${info.dir}\0${key}`;
  let known = fileKeys.get(id);
  if (known === void 0) {
    known = resolveFile(resolve3(info.dir, key)) !== void 0;
    fileKeys.set(id, known);
  }
  return known;
}
function browserRule(info, wanted) {
  for (const [key, value] of info.browser) {
    if (isFileKey(info, key)) {
      if (forms(resolve3(info.dir, key)).includes(wanted)) return value === false ? false : resolve3(info.dir, value);
    } else if (key === wanted) {
      return value === false ? false : value.startsWith(".") ? resolve3(info.dir, value) : value;
    }
  }
  return void 0;
}
var shimPackageDirs;
function shimPackages() {
  if (shimPackageDirs !== void 0) return shimPackageDirs;
  const seen = /* @__PURE__ */ new Set();
  const visit = (names, dir) => {
    for (const name of names) {
      const found = installedAt(name, dir);
      if (found === void 0 || seen.has(found)) continue;
      seen.add(found);
      visit(Object.keys(JSON.parse(readFileSync4(join2(found, "package.json"), "utf8")).dependencies ?? {}), found);
    }
  };
  const root = JSON.parse(readFileSync4(join2(PACKAGE_ROOT, "package.json"), "utf8"));
  visit(root.orivon?.shimPackages ?? [], HERE);
  shimPackageDirs = seen;
  return seen;
}
function isShimTree(file) {
  if (file.startsWith(SHIM_DIR)) return true;
  const dirs = shimPackages();
  if (!Array.from(dirs).some((dir) => file.startsWith(`${dir}${sep2}`))) return false;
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
  const info = packageOf(join2(dir, "package.json"));
  if (info === void 0) return void 0;
  const subpath = specifier.slice(packageName(specifier).length + 1);
  if (JSON.parse(readFileSync4(join2(dir, "package.json"), "utf8")).exports !== void 0) return { info, file: void 0 };
  return { info, file: resolveFile(resolve3(dir, subpath === "" ? info.main : subpath)) };
}
async function resolveBrowserField(build, args) {
  const from = packageOf(args.importer);
  const isRelative = args.path.startsWith(".") || args.path.startsWith("/");
  let request = args.path;
  if (from !== void 0 && from.browser.length > 0) {
    const rule2 = browserRule(from, isRelative ? resolve3(dirname4(args.importer), request) : request);
    const wanted = isRelative ? resolveFile(resolve3(dirname4(args.importer), request)) : void 0;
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
    const file = resolveFile(resolve3(dirname4(args.importer), request));
    target = from === void 0 || file === void 0 ? void 0 : { info: from, file };
  } else {
    target = locateInstalled(request, dirname4(args.importer));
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
function carryContext2(source, file) {
  return carryContext(source, file);
}
function carryMapped2(source, options) {
  return carryMapped(source, options);
}
function orivonShimPlugin(options = {}) {
  return {
    name: "orivon-shim",
    setup(build) {
      const specifiers = new Set(TABLE.entries.map((entry) => entry.specifier));
      const context = registerContext(build, options.asyncContext ?? "auto", PACKAGE_SOURCES, specifiers, (plugin) => plugin.name === "orivon-shim");
      const optional = registerOptions(build, options, PACKAGE_SOURCES, isShimTree, context.step === void 0 ? [] : [context.step]);
      const packageRows = {};
      build.onResolve({ filter: /^(orivon-node-shim\/sqlite-ready|@sqlite\.org\/sqlite-wasm)$/ }, (args) => {
        const shimPath = SHIM_SUBPATHS[args.path];
        return { path: shimPath ?? sqliteEngine() };
      });
      build.onResolve({ filter: /^better-sqlite3$/ }, (args) => {
        const path = PACKAGE_REPLACEMENTS[args.path];
        return args.kind === "require-call" ? requireWrapper(path) : { path };
      });
      build.onResolve({ filter: /^@electron\/remote\/main$/ }, (args) => optional.shared?.(REMOTE_MAIN, args) ?? { path: REMOTE_MAIN_MODULE });
      const answerRow = async (entry, args) => {
        const stub = optional.shared?.(entry.prefixOnly === true ? `node:${entry.specifier}` : entry.specifier, args);
        if (stub !== void 0) return stub;
        if (entry.kind === "local") {
          const path = join2(SHIM_DIR, entry.implementation.replace(/\.js$/, ".ts"));
          return args.kind === "require-call" ? requireWrapper(path) : { path };
        }
        packageRows[entry.specifier] ??= build.resolve(packageRequest(entry.implementation), { kind: args.kind, resolveDir: shimPackageDir(entry.implementation), pluginData: PACKAGE_RESOLVE_MARK });
        const resolved = await packageRows[entry.specifier];
        return resolved.errors.length > 0 ? { errors: resolved.errors } : { path: resolved.path };
      };
      for (const [name, specifier] of Object.entries(OWN_TREE_ROWS)) {
        const entry = TABLE.entries.find((candidate) => candidate.specifier === specifier);
        if (entry === void 0) continue;
        build.onResolve({ filter: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`) }, async (args) => {
          if (args.pluginData === PACKAGE_RESOLVE_MARK || !isShimTree(args.importer)) return void 0;
          return await answerRow(entry, args);
        });
      }
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.pluginData === PACKAGE_RESOLVE_MARK || !isShimTree(args.importer)) return void 0;
        return await resolveBrowserField(build, args);
      });
      for (const entry of TABLE.entries) {
        const escaped = entry.specifier.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
        build.onResolve({ filter: new RegExp(entry.prefixOnly === true ? `^node:${escaped}$` : `^(?:node:)?${escaped}$`) }, async (args) => {
          if (args.pluginData === PACKAGE_RESOLVE_MARK) return void 0;
          return await answerRow(entry, args);
        });
      }
      const sourcemap = build.initialOptions.sourcemap === void 0 || build.initialOptions.sourcemap === false ? false : "inline";
      build.onLoad({ filter: /\.[cm]?ts$/, namespace: "file" }, async (args) => {
        if (!realpathSync4(args.path).startsWith(PACKAGE_SOURCES)) return void 0;
        const source = readFileSync4(args.path, "utf8");
        try {
          const { code } = await build.esbuild.transform(source, { loader: "ts", tsconfigRaw: shimTsconfigRaw, sourcefile: args.path, sourcemap });
          return { contents: withNotice(await context.shimFile(code, args.path)), loader: "js" };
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
        return optional.standIn?.(args) ?? {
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
  carryContext2 as carryContext,
  carryMapped2 as carryMapped,
  orivonShimPlugin,
  packageOf,
  shimAssets,
  shimTsconfigRaw,
  virtualRoot
};
