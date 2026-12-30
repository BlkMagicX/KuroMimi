"""Fixed local numerical/symbolic worker. The expression is input data only."""
import ast
import json
import math
import sys

if sys.platform != "win32":
    import resource
    resource.setrlimit(resource.RLIMIT_CPU, (4, 5))
    if sys.platform.startswith("linux"):
        resource.setrlimit(resource.RLIMIT_AS, (512 << 20, 512 << 20))

symbolic = sys.argv[1] == "sympy"
if symbolic:
    # -I -S disables startup hooks, PYTHONPATH, the working directory and
    # user packages. Add only the interpreter's own package directories.
    import os
    import sysconfig
    prefix = os.path.dirname(os.path.dirname(sys.executable))
    if os.path.isfile(os.path.join(prefix, "pyvenv.cfg")):
        sys.path.append(os.path.join(prefix, "Lib", "site-packages") if sys.platform == "win32"
                        else os.path.join(prefix, "lib", "python%d.%d" % sys.version_info[:2], "site-packages"))
    sys.path.extend([sysconfig.get_path("purelib"), sysconfig.get_path("platlib")])
    try:
        import sympy as lib
    except ImportError:
        print('{"error":"sympy"}')
        sys.exit()
    names = {"pi": lib.pi, "e": lib.E, **{v: lib.Symbol(v) for v in "xyz"}}
else:
    lib = math
    names = {"pi": math.pi, "e": math.e}

functions = {k: getattr(lib, k) for k in ("sin", "cos", "tan", "exp", "log", "sqrt")}
functions["abs"] = abs
if symbolic:
    functions.update(diff=lambda t: lib.diff(t, names["x"]), expand=lib.expand, factor=lib.factor)
else:
    functions.update(erf=math.erf, floor=math.floor, ceil=math.ceil)

def value(node):
    if isinstance(node, ast.Constant) and type(node.value) in (int, float):
        if type(node.value) is int:
            if node.value.bit_length() > 256:
                raise ValueError
            return lib.Integer(node.value) if symbolic else node.value
        if not math.isfinite(node.value) or abs(node.value) > 1e100:
            raise ValueError
        return lib.Float(node.value) if symbolic else node.value
    if isinstance(node, ast.Name):
        return names[node.id]
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
        arg = value(node.operand)
        return -arg if isinstance(node.op, ast.USub) else arg
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and not node.keywords and len(node.args) == 1:
        return functions[node.func.id](value(node.args[0]))
    if isinstance(node, ast.BinOp):
        left = checked(value(node.left))
        right = checked(value(node.right))
        if isinstance(node.op, ast.Add):
            return left + right
        if isinstance(node.op, ast.Sub):
            return left - right
        if isinstance(node.op, ast.Mult):
            return left * right
        if isinstance(node.op, ast.Div):
            return left / right
        if isinstance(node.op, ast.Pow):
            if symbolic and right.is_Integer is not True:
                raise ValueError
            if abs(right) > (32 if symbolic else 1024):
                raise ValueError
            return left ** right
    raise ValueError

def checked(v):
    if symbolic:
        if v.is_finite is False or any(n.bit_length() > 8192 for n in map(int, v.atoms(lib.Integer))):
            raise ValueError
    elif type(v) is int:
        if v.bit_length() > 8192:
            raise ValueError
    elif type(v) is not float or not math.isfinite(v):
        raise ValueError
    return v

tree = ast.parse(sys.stdin.read().strip(), mode="eval")
if sum(1 for _ in ast.walk(tree)) > 128:
    raise ValueError
result = checked(value(tree.body))
output = json.dumps({"value": str(result) if symbolic else result}, allow_nan=False)
if len(output) > 32768:
    raise ValueError
print(output)
