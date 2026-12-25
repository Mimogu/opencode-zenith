// Zero-Turn-Waste Post-Edit Syntax & Symbol Micro-Sensor.
// Runs in `tool.hook("execute.after")` on succeeded file-modifying calls.
// Appends 0 bytes when valid; appends a concise 1-4 line diagnostic notice when broken.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SENSOR_TAG = "[harness post-edit sensor]";

const EDIT_TOOLS = new Set(["edit", "write", "patch", "multiedit", "apply_patch", "hashline_edit"]);
const EDIT_TOOL_FAILURE_RE = /^\s*(?:Error(?::|\s+(?:reading|writing|applying|editing)\b)|### Error\b|oldString not found|Failed to apply|hashline_edit (?:aborted|failed)\b|Stale anchor\b|Invalid anchor\b|Hash mismatch\b)/im;
const SKIP_PATH_RE = /(?:^|[\\/])(?:__fixtures__|__snapshots__|fixtures?|templates?)(?:[\\/]|$)|\.snap$|\.template(?:\.[^/\\]+)?$|\.(?:tpl|tmpl|hbs|mustache|ejs|eta|j2|jinja2?)$/i;
const TEMPLATE_PLACEHOLDER_RE = /\{\{[^{}\n]+\}\}/;
const ANSI_RE = /\x1B\[[0-?]*[ -/]*[@-~]/g;
const MAX_CHECK_BYTES = 2 * 1024 * 1024;

const JS_LOADERS = new Map([
  [".js", "js"],
  [".mjs", "js"],
  [".cjs", "js"],
  [".jsx", "jsx"],
  [".ts", "ts"],
  [".tsx", "tsx"],
]);

function expandHome(p) {
  const trimmed = String(p || "").trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function extractEditedPaths(tool, input, fallbackDir = "") {
  const name = String(tool || "").toLowerCase();
  if (!EDIT_TOOLS.has(name) || !input || typeof input !== "object") return [];
  const raw = [];
  const direct = input.filePath ?? input.path ?? input.file_path ?? input.target;
  if (typeof direct === "string" && direct.trim()) raw.push(direct.trim());

  if (Array.isArray(input.edits)) {
    for (const ed of input.edits) {
      const p = ed?.filePath ?? ed?.path ?? ed?.file_path;
      if (typeof p === "string" && p.trim()) raw.push(p.trim());
    }
  }

  if (name === "apply_patch" || name === "patch") {
    const patchBody = String(input.patch ?? input.patchText ?? input.diff ?? input.content ?? "");
    if (patchBody) {
      for (const m of patchBody.matchAll(/^\*\*\*\s+(?:Update|Add)\s+File:\s+(.+)$/gm)) {
        if (m[1]?.trim()) raw.push(m[1].trim());
      }
      for (const m of patchBody.matchAll(/^\+\+\+\s+(?:b\/)?([^\t\r\n]+)$/gm)) {
        const p = m[1]?.trim();
        if (p && p !== "/dev/null") raw.push(p);
      }
    }
  }

  const candidateBase = input.workdir ?? input.cwd ?? input.directory ?? fallbackDir;
  const baseDir = typeof candidateBase === "string" && candidateBase.trim() ? expandHome(candidateBase) : "";
  const seen = new Set();
  const out = [];
  for (const p of raw) {
    const expanded = expandHome(p);
    const resolved = path.isAbsolute(expanded)
      ? path.normalize(expanded)
      : baseDir
        ? path.resolve(baseDir, expanded)
        : path.resolve(expanded);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      out.push({ display: p, resolved });
    }
  }
  return out;
}

export function shouldSkipSensorPath(filePath) {
  if (!filePath) return true;
  return SKIP_PATH_RE.test(filePath);
}

function cleanDiagLines(text, maxLines = 4) {
  return String(text || "")
    .replace(ANSI_RE, "")
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)
    .slice(0, maxLines);
}

function formatBunTranspilerError(err) {
  if (Array.isArray(err?.errors) && err.errors.length > 0) {
    const lines = [];
    for (const item of err.errors.slice(0, 3)) {
      if (item?.position && item.position.line != null) {
        const loc = `line ${item.position.line}:${item.position.column ?? 0}`;
        lines.push(`${loc}: ${item.message || "Syntax error"}`);
      } else {
        const rendered = typeof Bun !== "undefined" && Bun.inspect ? Bun.inspect(item) : String(item?.message || item);
        for (const l of cleanDiagLines(rendered, 2)) lines.push(l);
      }
      if (lines.length >= 4) break;
    }
    if (lines.length) return lines.slice(0, 4);
  }
  return cleanDiagLines(err?.message || String(err), 4);
}

// Pure-stdlib Python 3 AST syntax (E9/F7) + undefined-symbol (F821/F822/F823) checker (<35 ms with `python3 -S`).
// Used automatically whenever `ruff` is missing (`ENOENT`) or `preferPythonAstFallback` is requested.
const PY_AST_FALLBACK_SCRIPT = String.raw`
import ast, builtins, sys

BUILTINS = set(dir(builtins)) | {
    "__annotations__", "__builtins__", "__cached__", "__dict__", "__doc__",
    "__file__", "__loader__", "__name__", "__package__", "__path__", "__spec__",
    "WindowsError", "EnvironmentError", "IOError",
}

def check_file(path):
    try:
        with open(path, "rb") as fh:
            raw = fh.read()
    except OSError:
        return []
    try:
        tree = ast.parse(raw, filename=path)
        compile(tree, path, "exec")
    except SyntaxError as exc:
        line = exc.lineno or 1
        col = exc.offset or 1
        return [f"{path}:{line}:{col}: E999 SyntaxError: {exc.msg}"]

    future_annotations = False
    for node in tree.body:
        if isinstance(node, ast.ImportFrom) and node.module == "__future__":
            for alias in node.names:
                if alias.name == "annotations":
                    future_annotations = True

    issues = []
    seen_issues = set()

    def report(node, code, msg):
        line = getattr(node, "lineno", 1) or 1
        col = (getattr(node, "col_offset", 0) or 0) + 1
        key = (line, col, code, msg)
        if key not in seen_issues:
            seen_issues.add(key)
            issues.append((line, col, f"{path}:{line}:{col}: {code} {msg}"))

    class Scope:
        __slots__ = ("kind", "bound", "local_stores", "globals_decl", "nonlocals_decl", "star_import", "in_class")
        def __init__(self, kind, in_class=False):
            self.kind = kind
            self.bound = set()
            self.local_stores = set()
            self.globals_decl = set()
            self.nonlocals_decl = set()
            self.star_import = False
            self.in_class = in_class

    def collect_pattern_names(pat, out):
        if pat is None:
            return
        cls = pat.__class__.__name__
        if cls == "MatchAs":
            if pat.name:
                out.add(pat.name)
            if pat.pattern:
                collect_pattern_names(pat.pattern, out)
        elif cls == "MatchStar":
            if pat.name:
                out.add(pat.name)
        elif cls == "MatchMapping":
            for p in pat.patterns:
                collect_pattern_names(p, out)
            if pat.rest:
                out.add(pat.rest)
        elif cls in ("MatchSequence", "MatchOr"):
            for p in pat.patterns:
                collect_pattern_names(p, out)
        elif cls == "MatchClass":
            for p in pat.patterns:
                collect_pattern_names(p, out)
            for p in pat.kwd_patterns:
                collect_pattern_names(p, out)

    module_global_stores = set()

    def prescan_scope_body(stmts, scope, is_comp=False):
        raw_stores = set()
        def walk_direct(n):
            if isinstance(n, ast.Global):
                scope.globals_decl.update(n.names)
                return
            if isinstance(n, ast.Nonlocal):
                scope.nonlocals_decl.update(n.names)
                return
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                raw_stores.add(n.name)
                for dec in n.decorator_list:
                    walk_direct(dec)
                if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    for d in n.args.defaults:
                        walk_direct(d)
                    for d in n.args.kw_defaults:
                        if d is not None:
                            walk_direct(d)
                else:
                    for b in n.bases:
                        walk_direct(b)
                    for kw in n.keywords:
                        walk_direct(kw.value)
                return
            if isinstance(n, ast.Lambda):
                for d in n.args.defaults:
                    walk_direct(d)
                for d in n.args.kw_defaults:
                    if d is not None:
                        walk_direct(d)
                return
            if isinstance(n, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
                if n.generators:
                    walk_direct(n.generators[0].iter)
                if not is_comp:
                    for sub in ast.walk(n):
                        if isinstance(sub, ast.NamedExpr) and isinstance(sub.target, ast.Name):
                            raw_stores.add(sub.target.id)
                return
            if isinstance(n, ast.NamedExpr) and isinstance(n.target, ast.Name):
                raw_stores.add(n.target.id)
                walk_direct(n.value)
                return
            if isinstance(n, (ast.Import, ast.ImportFrom)):
                for alias in n.names:
                    if alias.name == "*":
                        scope.star_import = True
                    else:
                        raw_stores.add(alias.asname or alias.name.split(".")[0])
                return
            if isinstance(n, ast.Name) and isinstance(n.ctx, (ast.Store, ast.Del)):
                raw_stores.add(n.id)
                return
            if isinstance(n, ast.ExceptHandler) and n.name:
                raw_stores.add(n.name)
            if n.__class__.__name__ == "TypeAlias" and isinstance(getattr(n, "name", None), ast.Name):
                raw_stores.add(n.name.id)
                return
            if n.__class__.__name__ == "match_case":
                collect_pattern_names(n.pattern, raw_stores)
            for ch in ast.iter_child_nodes(n):
                walk_direct(ch)

        for s in stmts:
            walk_direct(s)
        for gname in (raw_stores & scope.globals_decl):
            module_global_stores.add(gname)
        scope.local_stores.update(raw_stores - scope.globals_decl - scope.nonlocals_decl)

    def precollect_all_global_stores(node):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            tmp = Scope("function")
            prescan_scope_body(node.body, tmp)
        for ch in ast.iter_child_nodes(node):
            precollect_all_global_stores(ch)

    precollect_all_global_stores(tree)

    mod_scope = Scope("module")
    mod_scope.bound.update(BUILTINS)
    mod_scope.bound.update(module_global_stores)
    prescan_scope_body(tree.body, mod_scope)

    deferred_fns = []
    deferred_annotations = []
    dunder_all_items = []

    def is_defined(name, stack):
        cur = stack[-1]
        if any(s.star_import for s in stack if s.kind != "class" or s is cur):
            return True
        if name in cur.globals_decl:
            return name in mod_scope.bound or name in BUILTINS
        if cur.kind == "function" and name in cur.local_stores:
            return name in cur.bound
        if cur.kind == "function" and cur.in_class and name == "__class__":
            return True
        for i in range(len(stack) - 1, -1, -1):
            s = stack[i]
            if s.kind == "class" and s is not cur:
                continue
            if name in s.bound:
                return True
            if s.kind == "function" and s.in_class and name == "__class__":
                return True
        return name in BUILTINS

    def bind_name(name, stack, for_walrus=False):
        cur = stack[-1]
        if for_walrus and cur.kind == "comp":
            for i in range(len(stack) - 2, -1, -1):
                if stack[i].kind != "comp":
                    target_scope = stack[i]
                    if name in target_scope.globals_decl:
                        mod_scope.bound.add(name)
                    else:
                        target_scope.bound.add(name)
                    return
        if name in cur.globals_decl:
            mod_scope.bound.add(name)
            return
        if name in cur.nonlocals_decl:
            for i in range(len(stack) - 2, -1, -1):
                if stack[i].kind == "function" and (name in stack[i].local_stores or name in stack[i].bound):
                    stack[i].bound.add(name)
                    return
        cur.bound.add(name)

    def bind_target(target, stack):
        if target is None:
            return
        if isinstance(target, ast.Name):
            bind_name(target.id, stack)
        elif isinstance(target, (ast.Tuple, ast.List)):
            for elt in target.elts:
                bind_target(elt, stack)
        elif isinstance(target, ast.Starred):
            bind_target(target.value, stack)
        else:
            visit_expr(target, stack)

    def push_type_params(node, stack):
        tps = getattr(node, "type_params", None)
        if not tps:
            return stack
        tp_scope = Scope("type_params", in_class=stack[-1].in_class or stack[-1].kind == "class")
        tp_stack = stack + [tp_scope]
        for tp in tps:
            tp_name = getattr(tp, "name", None)
            if isinstance(tp_name, str):
                tp_scope.bound.add(tp_name)
                tp_scope.local_stores.add(tp_name)
            for attr in ("bound", "default_value"):
                sub = getattr(tp, attr, None)
                if sub is not None:
                    visit_expr(sub, tp_stack)
        return tp_stack

    def handle_annotation(ann, stack, force_defer=False):
        if ann is None:
            return
        if future_annotations or force_defer:
            deferred_annotations.append((ann, list(stack)))
        else:
            visit_expr(ann, stack)

    def visit_comp(node, stack):
        gens = node.generators
        visit_expr(gens[0].iter, stack)
        comp_scope = Scope("comp", in_class=stack[-1].in_class or stack[-1].kind == "class")
        comp_stack = stack + [comp_scope]
        for idx, gen in enumerate(gens):
            if idx > 0:
                visit_expr(gen.iter, comp_stack)
            bind_target(gen.target, comp_stack)
            for cond in gen.ifs:
                visit_expr(cond, comp_stack)
        if isinstance(node, ast.DictComp):
            visit_expr(node.key, comp_stack)
            visit_expr(node.value, comp_stack)
        else:
            visit_expr(node.elt, comp_stack)

    def visit_lambda(node, stack):
        for d in node.args.defaults:
            visit_expr(d, stack)
        for d in node.args.kw_defaults:
            if d is not None:
                visit_expr(d, stack)
        fn_scope = Scope("function", in_class=stack[-1].in_class or stack[-1].kind == "class")
        for arg_list in (node.args.posonlyargs, node.args.args, node.args.kwonlyargs):
            for a in arg_list:
                fn_scope.bound.add(a.arg)
                fn_scope.local_stores.add(a.arg)
        if node.args.vararg:
            fn_scope.bound.add(node.args.vararg.arg)
            fn_scope.local_stores.add(node.args.vararg.arg)
        if node.args.kwarg:
            fn_scope.bound.add(node.args.kwarg.arg)
            fn_scope.local_stores.add(node.args.kwarg.arg)
        fn_stack = stack + [fn_scope]
        deferred_fns.append(lambda b=node.body, s=fn_stack: visit_expr(b, s))

    def visit_expr(node, stack):
        if node is None:
            return
        if isinstance(node, ast.Name):
            if isinstance(node.ctx, ast.Load):
                if not is_defined(node.id, stack):
                    report(node, "F821", f"Undefined name '{node.id}'")
            elif isinstance(node.ctx, ast.Del):
                if not is_defined(node.id, stack):
                    report(node, "F821", f"Undefined name '{node.id}'")
                stack[-1].bound.discard(node.id)
            elif isinstance(node.ctx, ast.Store):
                bind_name(node.id, stack)
            return
        if isinstance(node, ast.NamedExpr):
            visit_expr(node.value, stack)
            if isinstance(node.target, ast.Name):
                bind_name(node.target.id, stack, for_walrus=True)
            else:
                bind_target(node.target, stack)
            return
        if isinstance(node, ast.Lambda):
            visit_lambda(node, stack)
            return
        if isinstance(node, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            visit_comp(node, stack)
            return
        for ch in ast.iter_child_nodes(node):
            visit_expr(ch, stack)

    def extract_dunder_all(val_node):
        if isinstance(val_node, (ast.List, ast.Tuple, ast.Set)):
            for elt in val_node.elts:
                if isinstance(elt, ast.Constant) and isinstance(elt.value, str):
                    dunder_all_items.append((elt, elt.value))

    def visit_pattern(pat, stack):
        if pat is None:
            return
        cls = pat.__class__.__name__
        if cls == "MatchValue":
            visit_expr(pat.value, stack)
        elif cls == "MatchMapping":
            for k in pat.keys:
                visit_expr(k, stack)
            for p in pat.patterns:
                visit_pattern(p, stack)
            if pat.rest:
                bind_name(pat.rest, stack)
        elif cls == "MatchClass":
            visit_expr(pat.cls, stack)
            for p in pat.patterns:
                visit_pattern(p, stack)
            for p in pat.kwd_patterns:
                visit_pattern(p, stack)
        elif cls == "MatchAs":
            if pat.pattern:
                visit_pattern(pat.pattern, stack)
            if pat.name:
                bind_name(pat.name, stack)
        elif cls == "MatchStar":
            if pat.name:
                bind_name(pat.name, stack)
        elif cls in ("MatchSequence", "MatchOr"):
            for p in pat.patterns:
                visit_pattern(p, stack)

    def visit_stmts(stmts, stack):
        local_fns = []
        for stmt in stmts:
            visit_stmt(stmt, stack, local_fns)
        for fn in local_fns:
            fn()

    def visit_stmt(node, stack, local_fns):
        cur = stack[-1]
        cls_name = node.__class__.__name__
        if isinstance(node, (ast.Global, ast.Nonlocal, ast.Pass, ast.Break, ast.Continue)):
            return
        if isinstance(node, ast.Import):
            for alias in node.names:
                bind_name(alias.asname or alias.name.split(".")[0], stack)
            return
        if isinstance(node, ast.ImportFrom):
            for alias in node.names:
                if alias.name == "*":
                    cur.star_import = True
                else:
                    bind_name(alias.asname or alias.name, stack)
            return
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for dec in node.decorator_list:
                visit_expr(dec, stack)
            sig_stack = push_type_params(node, stack)
            for d in node.args.defaults:
                visit_expr(d, sig_stack)
            for d in node.args.kw_defaults:
                if d is not None:
                    visit_expr(d, sig_stack)
            for arg_list in (node.args.posonlyargs, node.args.args, node.args.kwonlyargs):
                for a in arg_list:
                    handle_annotation(a.annotation, sig_stack)
            if node.args.vararg:
                handle_annotation(node.args.vararg.annotation, sig_stack)
            if node.args.kwarg:
                handle_annotation(node.args.kwarg.annotation, sig_stack)
            handle_annotation(node.returns, sig_stack)

            bind_name(node.name, stack)

            fn_scope = Scope("function", in_class=cur.in_class or cur.kind == "class")
            prescan_scope_body(node.body, fn_scope)
            for arg_list in (node.args.posonlyargs, node.args.args, node.args.kwonlyargs):
                for a in arg_list:
                    fn_scope.bound.add(a.arg)
                    fn_scope.local_stores.add(a.arg)
            if node.args.vararg:
                fn_scope.bound.add(node.args.vararg.arg)
                fn_scope.local_stores.add(node.args.vararg.arg)
            if node.args.kwarg:
                fn_scope.bound.add(node.args.kwarg.arg)
                fn_scope.local_stores.add(node.args.kwarg.arg)

            fn_stack = sig_stack + [fn_scope]
            local_fns.append(lambda b=node.body, s=fn_stack: visit_stmts(b, s))
            return
        if isinstance(node, ast.ClassDef):
            for dec in node.decorator_list:
                visit_expr(dec, stack)
            cls_sig_stack = push_type_params(node, stack)
            for b in node.bases:
                visit_expr(b, cls_sig_stack)
            for kw in node.keywords:
                visit_expr(kw.value, cls_sig_stack)
            cls_scope = Scope("class", in_class=True)
            prescan_scope_body(node.body, cls_scope)
            cls_stack = cls_sig_stack + [cls_scope]
            cls_fns = []
            for s in node.body:
                visit_stmt(s, cls_stack, cls_fns)
            bind_name(node.name, stack)
            local_fns.extend(cls_fns)
            return
        if cls_name == "TypeAlias":
            tp_stack = push_type_params(node, stack)
            if isinstance(getattr(node, "name", None), ast.Name):
                bind_name(node.name.id, stack)
            handle_annotation(node.value, tp_stack, force_defer=True)
            return
        if isinstance(node, ast.Assign):
            visit_expr(node.value, stack)
            for t in node.targets:
                bind_target(t, stack)
                if cur is mod_scope and isinstance(t, ast.Name) and t.id == "__all__":
                    extract_dunder_all(node.value)
            return
        if isinstance(node, ast.AnnAssign):
            if node.value is not None:
                visit_expr(node.value, stack)
            handle_annotation(node.annotation, stack)
            if node.value is not None or not isinstance(node.target, ast.Name):
                bind_target(node.target, stack)
                if cur is mod_scope and isinstance(node.target, ast.Name) and node.target.id == "__all__" and node.value is not None:
                    extract_dunder_all(node.value)
            return
        if isinstance(node, ast.AugAssign):
            if isinstance(node.target, ast.Name):
                if not is_defined(node.target.id, stack):
                    report(node.target, "F821", f"Undefined name '{node.target.id}'")
                visit_expr(node.value, stack)
                bind_name(node.target.id, stack)
                if cur is mod_scope and node.target.id == "__all__":
                    extract_dunder_all(node.value)
            else:
                visit_expr(node.target, stack)
                visit_expr(node.value, stack)
            return
        if isinstance(node, ast.Delete):
            for t in node.targets:
                visit_expr(t, stack)
            return
        if isinstance(node, (ast.For, ast.AsyncFor)):
            visit_expr(node.iter, stack)
            bind_target(node.target, stack)
            for s in node.body:
                visit_stmt(s, stack, local_fns)
            for s in node.orelse:
                visit_stmt(s, stack, local_fns)
            return
        if isinstance(node, (ast.With, ast.AsyncWith)):
            for item in node.items:
                visit_expr(item.context_expr, stack)
                if item.optional_vars is not None:
                    bind_target(item.optional_vars, stack)
            for s in node.body:
                visit_stmt(s, stack, local_fns)
            return
        if isinstance(node, ast.If):
            visit_expr(node.test, stack)
            for s in node.body:
                visit_stmt(s, stack, local_fns)
            for s in node.orelse:
                visit_stmt(s, stack, local_fns)
            return
        if isinstance(node, ast.While):
            visit_expr(node.test, stack)
            for s in node.body:
                visit_stmt(s, stack, local_fns)
            for s in node.orelse:
                visit_stmt(s, stack, local_fns)
            return
        if isinstance(node, ast.Try) or cls_name == "TryStar":
            for s in node.body:
                visit_stmt(s, stack, local_fns)
            for h in node.handlers:
                if h.type is not None:
                    visit_expr(h.type, stack)
                was_bound = h.name in cur.bound if h.name else False
                if h.name:
                    bind_name(h.name, stack)
                for s in h.body:
                    visit_stmt(s, stack, local_fns)
                if h.name and not was_bound:
                    cur.bound.discard(h.name)
            for s in node.orelse:
                visit_stmt(s, stack, local_fns)
            for s in node.finalbody:
                visit_stmt(s, stack, local_fns)
            return
        if cls_name == "Match":
            visit_expr(node.subject, stack)
            for case in node.cases:
                visit_pattern(case.pattern, stack)
                if case.guard is not None:
                    visit_expr(case.guard, stack)
                for s in case.body:
                    visit_stmt(s, stack, local_fns)
            return
        if isinstance(node, (ast.Return, ast.Expr, ast.Yield, ast.YieldFrom)):
            visit_expr(node.value, stack)
            return
        if isinstance(node, ast.Raise):
            visit_expr(node.exc, stack)
            visit_expr(node.cause, stack)
            return
        if isinstance(node, ast.Assert):
            visit_expr(node.test, stack)
            visit_expr(node.msg, stack)
            return
        for ch in ast.iter_child_nodes(node):
            visit_expr(ch, stack)

    visit_stmts(tree.body, [mod_scope])
    while deferred_fns:
        fn = deferred_fns.pop(0)
        fn()
    for ann, snap in deferred_annotations:
        visit_expr(ann, snap)
    while deferred_fns:
        fn = deferred_fns.pop(0)
        fn()

    if dunder_all_items and not mod_scope.star_import:
        for elt, export_name in dunder_all_items:
            if export_name not in mod_scope.bound and export_name not in BUILTINS:
                report(elt, "F822", f"Undefined name '{export_name}' in __all__")

    issues.sort(key=lambda x: (x[0], x[1]))
    return [x[2] for x in issues[:4]]

out = check_file(sys.argv[1])
if out:
    sys.stdout.write("\n".join(out) + "\n")
    sys.exit(1)
`;

export function checkPythonAstFallback(filePath) {
  const bins = process.platform === "win32" ? ["python", "python3"] : ["python3", "python"];
  for (const bin of bins) {
    const res = spawnSync(bin, ["-S", "-c", PY_AST_FALLBACK_SCRIPT, filePath], {
      timeout: 350,
      encoding: "utf8",
      windowsHide: true,
    });
    if (res.error) {
      if (res.error.code === "ENOENT") continue;
      return null;
    }
    if (res.signal || res.status === 0) return null;
    const lines = cleanDiagLines(res.stdout || res.stderr, 4);
    return lines.length ? lines : null;
  }
  return null;
}

export function checkFileSyntaxAndSymbols(filePath, { preferPythonAstFallback = false } = {}) {
  if (shouldSkipSensorPath(filePath)) return null;
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size > MAX_CHECK_BYTES) return null;

  const ext = path.extname(filePath).toLowerCase();
  if (!ext) return null;

  if (ext === ".json") {
    let src = "";
    try {
      src = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    } catch {
      return null;
    }
    if (TEMPLATE_PLACEHOLDER_RE.test(src)) return null;
    try {
      JSON.parse(src);
      return null;
    } catch (e) {
      return cleanDiagLines(e?.message || String(e), 4);
    }
  }

  if (ext === ".toml") {
    if (typeof Bun === "undefined" || typeof Bun.TOML?.parse !== "function") return null;
    let src = "";
    try {
      src = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    } catch {
      return null;
    }
    if (TEMPLATE_PLACEHOLDER_RE.test(src)) return null;
    try {
      Bun.TOML.parse(src);
      return null;
    } catch (e) {
      return cleanDiagLines(e?.message || String(e), 4);
    }
  }

  if (JS_LOADERS.has(ext)) {
    const loader = JS_LOADERS.get(ext);
    let src = "";
    try {
      src = fs.readFileSync(filePath, "utf8");
    } catch {
      return null;
    }
    // Preserve exact line numbers when stripping a leading shebang line.
    const normalized = src.startsWith("#!") ? src.replace(/^#![^\r\n]*/, "//") : src;
    if (typeof Bun !== "undefined" && typeof Bun.Transpiler === "function") {
      try {
        const transpiler = new Bun.Transpiler({ loader });
        transpiler.scan(normalized);
        transpiler.transformSync(normalized);
        return null;
      } catch (e) {
        return formatBunTranspilerError(e);
      }
    }
    if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
      const res = spawnSync("node", ["--check", filePath], { timeout: 400, encoding: "utf8" });
      if (res.error || res.signal || res.status === 0) return null;
      return cleanDiagLines(res.stderr || res.stdout, 4);
    }
    return null;
  }

  if (ext === ".py") {
    if (preferPythonAstFallback || process.env.OPENCODE_PYTHON_AST_FALLBACK === "1") {
      return checkPythonAstFallback(filePath);
    }
    const ruff = spawnSync(
      "ruff",
      ["check", "--select=E9,F63,F7,F82", "--output-format=concise", "--quiet", filePath],
      { timeout: 400, encoding: "utf8" }
    );
    if (!ruff.error) {
      if (ruff.signal || ruff.status === 0) return null;
      const lines = cleanDiagLines(ruff.stdout || ruff.stderr, 4);
      return lines.length ? lines : null;
    }
    if (ruff.error.code === "ENOENT") {
      return checkPythonAstFallback(filePath);
    }
    return null;
  }

  if (ext === ".sh" || ext === ".bash") {
    const sh = spawnSync("bash", ["-n", filePath], { timeout: 300, encoding: "utf8" });
    if (sh.error || sh.signal || sh.status === 0) return null;
    const lines = cleanDiagLines(sh.stderr || sh.stdout, 4);
    return lines.length ? lines : null;
  }

  return null;
}

export function appendToToolAfterEvent(ev, suffix) {
  if (!ev || !suffix) return false;
  let touched = false;

  if (typeof ev.result === "string") {
    if (!ev.result.includes(SENSOR_TAG)) {
      ev.result = ev.result + suffix;
      touched = true;
    }
  } else if (ev.result && typeof ev.result === "object") {
    const nextResult = { ...ev.result };
    if (typeof nextResult.content === "string") {
      if (!nextResult.content.includes(SENSOR_TAG)) {
        nextResult.content = nextResult.content + suffix;
        touched = true;
      }
    } else if (Array.isArray(nextResult.content)) {
      const already = nextResult.content.some((c) => typeof c?.text === "string" && c.text.includes(SENSOR_TAG));
      if (!already) {
        const content = nextResult.content.slice();
        let lastTextIdx = -1;
        for (let i = content.length - 1; i >= 0; i--) {
          if (content[i]?.type === "text" && typeof content[i].text === "string") {
            lastTextIdx = i;
            break;
          }
        }
        if (lastTextIdx >= 0) {
          content[lastTextIdx] = { ...content[lastTextIdx], text: content[lastTextIdx].text + suffix };
        } else {
          content.push({ type: "text", text: suffix.trimStart() });
        }
        nextResult.content = content;
        touched = true;
      }
    }
    if (typeof nextResult.output === "string" && !nextResult.output.includes(SENSOR_TAG)) {
      nextResult.output = nextResult.output + suffix;
      touched = true;
    }
    if (typeof nextResult.value === "string" && !nextResult.value.includes(SENSOR_TAG)) {
      nextResult.value = nextResult.value + suffix;
      touched = true;
    }
    if (touched) ev.result = nextResult;
  }

  if (typeof ev.output === "string" && !ev.output.includes(SENSOR_TAG)) {
    ev.output = ev.output + suffix;
    touched = true;
  }

  return touched;
}

export function runPostEditSensor(ev, opts = {}) {
  if (!ev || process.env.OPENCODE_NO_POST_EDIT_SENSOR === "1") return null;
  if (ev.status === "error" || ev.error) return null;
  const tool = String(ev.tool || "").toLowerCase();
  if (!EDIT_TOOLS.has(tool)) return null;

  // Do not run if the edit tool reported failure / hash mismatch inside its own output
  const existingText =
    typeof ev.result === "string"
      ? ev.result
      : typeof ev.result?.content === "string"
        ? ev.result.content
        : typeof ev.output === "string"
          ? ev.output
          : (Array.isArray(ev.result?.content) ? ev.result.content.map((c) => c?.text || "").join("\n") : "") ||
            String(ev.result?.output ?? ev.result?.value ?? "");
  if (EDIT_TOOL_FAILURE_RE.test(existingText.slice(0, 800))) {
    return null;
  }

  const fallbackDir =
    opts.directory ?? opts.cwd ?? ev.directory ?? ev.workdir ?? ev.cwd ?? ev.location?.directory ?? "";
  const targets = extractEditedPaths(tool, ev.input, fallbackDir);
  if (!targets.length) return null;

  const notices = [];
  for (const { display, resolved } of targets) {
    if (shouldSkipSensorPath(display) || shouldSkipSensorPath(resolved)) continue;
    const issues = checkFileSyntaxAndSymbols(resolved, opts);
    if (issues && issues.length > 0) {
      notices.push(
        `\n\n${SENSOR_TAG} Syntax/symbol issue in ${display}:\n${issues.slice(0, 4).join("\n")}\nFix before continuing.`
      );
    }
  }

  if (!notices.length) return null;
  const suffix = notices.join("");
  appendToToolAfterEvent(ev, suffix);
  return suffix;
}
