"""The Python half of agentbox's house-stack checks (lib/house-checks.mjs runs it): coding-core's rules for Python, read
from the syntax tree, so a model gets exact findings it can act on. Standard library only.

    python3 -I -B house_checks.py < {"root": DIR, "logic": [files], "source": [files]}
    -> [{"file", "line", "rule", "message"}]

- logic-effects:  a logic module (app/logic/) does I/O, reads the clock, randomness or the environment;
- logic-mutation: a function in a logic module changes an argument it was given (item assignment, .append, ...);
- money-float:    a price/amount/cents/cost... is a float (annotation, float() or a decimal literal).
"""
import ast
import json
import re
import sys
from pathlib import Path

IO_MODULES = {"os", "subprocess", "requests", "httpx", "sqlite3", "socket", "shutil", "urllib", "http", "aiohttp", "smtplib",
              "ftplib", "pathlib", "glob", "tempfile", "random", "secrets", "fastapi", "starlette", "textual"}
IO_CALLS = {"open", "print", "input"}
CLOCK = {"now", "utcnow", "today", "time", "monotonic", "perf_counter", "sleep", "time_ns"}
CLOCK_ROOTS = {"datetime", "date", "time", "dt", "pendulum", "arrow"}
RANDOM_ROOTS = {"random", "secrets", "uuid", "os", "subprocess", "requests", "httpx", "sqlite3", "socket", "shutil"}
UUID_CALLS = {"uuid1", "uuid4"}
FILE_METHODS = {"read_text", "write_text", "read_bytes", "write_bytes", "unlink", "mkdir", "rmdir", "touch", "iterdir"}
MUTATORS = {"append", "extend", "insert", "pop", "remove", "clear", "sort", "reverse", "update", "setdefault", "popitem",
            "add", "discard", "__setitem__", "__delitem__"}
MONEY = {"price", "prices", "amount", "amounts", "cents", "cost", "costs", "balance", "balances", "fee", "fees", "subtotal",
         "payment", "payments", "money", "refund", "refunds", "wage", "salary"}


def words(name: str) -> set[str]:
    return {w.lower() for w in re.findall(r"[A-Z]?[a-z]+|[A-Z]+(?![a-z])", name)}


def is_money(name: str) -> bool:
    return bool(words(name) & MONEY)


def root(node: ast.AST) -> ast.AST:
    while isinstance(node, (ast.Attribute, ast.Subscript, ast.Call)):
        node = node.func if isinstance(node, ast.Call) else node.value
    return node


def dotted(node: ast.AST) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return f"{dotted(node.value)}.{node.attr}"
    if isinstance(node, ast.Subscript):
        return f"{dotted(node.value)}[...]"
    if isinstance(node, ast.Call):
        return f"{dotted(node.func)}(...)"
    return "..."


def is_float_annotation(node: ast.AST | None) -> bool:
    if node is None:
        return False
    if isinstance(node, ast.Name):
        return node.id == "float"
    if isinstance(node, ast.BinOp):  # float | None
        return is_float_annotation(node.left) or is_float_annotation(node.right)
    if isinstance(node, ast.Subscript):  # Optional[float], list[float]
        return is_float_annotation(node.slice)
    if isinstance(node, ast.Tuple):
        return any(is_float_annotation(e) for e in node.elts)
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return bool(re.search(r"\bfloat\b", node.value))
    return False


def float_value(node: ast.AST | None) -> bool:
    if isinstance(node, ast.Constant) and type(node.value) is float:
        return True
    if isinstance(node, ast.UnaryOp):
        return float_value(node.operand)
    return isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "float"


def effects(tree: ast.AST, out: list, file: str) -> None:
    def add(node: ast.AST, msg: str) -> None:
        out.append({"file": file, "line": node.lineno, "rule": "logic-effects", "message": msg})
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                if a.name.split(".")[0] in IO_MODULES:
                    add(node, f"imports {a.name} (I/O, the clock or randomness) in a logic module")
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            if mod.split(".")[0] in IO_MODULES or re.search(r"(^|\.)(db|main|store|storage|api|tui)$", mod):
                add(node, f"imports from {('.' * node.level) + mod} (I/O, the clock, randomness or the app's edges) in a logic module")
        elif isinstance(node, ast.Call):
            f = node.func
            if isinstance(f, ast.Name) and f.id in IO_CALLS:
                add(node, f"calls {f.id}() in a logic module")
            elif isinstance(f, ast.Attribute):
                r = root(f)
                rn = r.id if isinstance(r, ast.Name) else ""
                if f.attr in CLOCK and (rn in CLOCK_ROOTS or f.attr in {"now", "utcnow", "today"}):
                    add(node, f"reads the clock ({dotted(f)}()) in a logic module")
                elif rn in RANDOM_ROOTS or f.attr in UUID_CALLS:
                    add(node, f"calls {dotted(f)}() (I/O or randomness) in a logic module")
                elif f.attr in FILE_METHODS:
                    add(node, f"touches files ({dotted(f)}()) in a logic module")
        elif isinstance(node, ast.Attribute) and node.attr == "environ" and isinstance(node.value, ast.Name) and node.value.id == "os":
            add(node, "reads os.environ in a logic module")


def mutation(tree: ast.AST, out: list, file: str) -> None:
    for fn in ast.walk(tree):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        a = fn.args
        params = {x.arg for x in [*a.posonlyargs, *a.args, *a.kwonlyargs, *([a.vararg] if a.vararg else []), *([a.kwarg] if a.kwarg else [])]}
        params -= {"self", "cls"}
        body = [n for stmt in fn.body for n in ast.walk(stmt)]
        # a parameter rebound to a new value (xs = list(xs)) is a copy from then on: not tracked
        rebound = {t.id for n in body if isinstance(n, (ast.Assign, ast.AugAssign, ast.AnnAssign, ast.For))
                   for t in (n.targets if isinstance(n, ast.Assign) else [n.target]) if isinstance(t, ast.Name)}
        params -= rebound
        if not params:
            continue

        def param_of(node: ast.AST) -> str | None:
            r = root(node)
            return r.id if isinstance(r, ast.Name) and r.id in params else None

        for n in body:
            hit = None
            if isinstance(n, (ast.Assign, ast.AugAssign, ast.AnnAssign, ast.Delete)):
                targets = n.targets if isinstance(n, (ast.Assign, ast.Delete)) else [n.target]
                for t in targets:
                    for e in (t.elts if isinstance(t, ast.Tuple) else [t]):
                        if isinstance(e, (ast.Attribute, ast.Subscript)) and (p := param_of(e)):
                            hit = f"{'deletes from' if isinstance(n, ast.Delete) else 'assigns to'} {dotted(e)}: changes the argument {p}"
            elif isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in MUTATORS and (p := param_of(n.func.value)):
                hit = f"{dotted(n.func)}() changes the argument {p}"
            elif isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in {"setattr", "delattr"} and n.args and (p := param_of(n.args[0])):
                hit = f"{n.func.id}() changes the argument {p}"
            if hit:
                out.append({"file": file, "line": n.lineno, "rule": "logic-mutation", "message": f"{fn.name}(): {hit}"})


def money(tree: ast.AST, out: list, file: str) -> None:
    def add(node: ast.AST, name: str, how: str) -> None:
        out.append({"file": file, "line": node.lineno, "rule": "money-float", "message": f"{name} is {how}: money as a float"})
    for n in ast.walk(tree):
        if isinstance(n, ast.AnnAssign):
            name = n.target.id if isinstance(n.target, ast.Name) else n.target.attr if isinstance(n.target, ast.Attribute) else ""
            if name and is_money(name) and (is_float_annotation(n.annotation) or float_value(n.value)):
                add(n, name, "annotated float" if is_float_annotation(n.annotation) else "given a float")
        elif isinstance(n, ast.Assign) and float_value(n.value):
            for t in n.targets:
                name = t.id if isinstance(t, ast.Name) else t.attr if isinstance(t, ast.Attribute) else ""
                if name and is_money(name):
                    add(n, name, "given a float")
        elif isinstance(n, ast.arg) and is_money(n.arg) and is_float_annotation(n.annotation):
            add(n, n.arg, "annotated float")
        elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and is_money(n.name) and is_float_annotation(n.returns):
            add(n, f"{n.name}()", "returns a float")
        elif isinstance(n, ast.Dict):
            for k, v in zip(n.keys, n.values):
                if isinstance(k, ast.Constant) and isinstance(k.value, str) and is_money(k.value) and float_value(v):
                    add(k, repr(k.value), "given a float")
        elif isinstance(n, ast.keyword) and n.arg and is_money(n.arg) and float_value(n.value):
            add(n.value, n.arg, "given a float")


def main() -> None:
    job = json.load(sys.stdin)
    root_dir = Path(job["root"])
    out: list = []
    for kind, files in (("logic", job.get("logic", [])), ("source", job.get("source", []))):
        for f in files:
            try:
                tree = ast.parse((root_dir / f).read_text(encoding="utf-8", errors="replace"), filename=f)
            except SyntaxError:
                continue  # the tests say so; nothing to check here
            if kind == "logic":
                effects(tree, out, f)
                mutation(tree, out, f)
            else:
                money(tree, out, f)
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main()
