const localReporter = `def send(key, status, location=None, timing=None):
    os.write(3, (json.dumps([key,status,location,timing])+chr(10)).encode())
`;

export function pytestScript(reporter = localReporter, finish = "") {
  return `
import sys, json, pytest, os, ast, functools, tokenize

# Check on the execution host, including symlinks changed after folder selection.
if "--" in sys.argv:
    base = os.path.realpath(os.getcwd())
    for selector in sys.argv[sys.argv.index("--")+1:]:
        path = os.path.realpath(selector.split("::", 1)[0])
        if os.path.commonpath([base, path]) != base:
            sys.exit("Test path outside workspace")


@functools.lru_cache(None)
def definitions(path):
    with tokenize.open(path) as f:
        tree = ast.parse(f.read(), filename=path)
    result = {}
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            start = min([node.lineno] + [d.lineno for d in node.decorator_list])
            for line in range(start, node.lineno + 1):
                result[line] = (node.lineno, node.col_offset + 1)
    return result

def position(item):
    try:
        source, offset, _ = item.location
        if offset is None or offset < 0:
            return None
        path = os.path.abspath(os.path.join(str(item.config.rootpath), source))
        line, column = offset + 1, 1
        if path.endswith('.py'):
            try:
                line, column = definitions(path).get(line, (line, column))
            except (OSError, SyntaxError, UnicodeError, LookupError):
                pass
        return dict(file=path, line=line, column=column)
    except Exception:
        # A custom collector may not provide a Python source location.
        return None

${reporter}
class Reporter:
    def __init__(self):
        self.running = {}

    def pytest_collection_finish(self, session):
        for item in session.items:
            send(item.nodeid, "ready", position(item))
    def pytest_runtest_logstart(self, nodeid, location):
        send(nodeid, "running")
    def pytest_runtest_logfinish(self, nodeid, location):
        send(nodeid, "finished")
    def pytest_runtest_logreport(self, report):
        key = report.nodeid
        status, duration = self.running.get(key, (None, 0))
        duration += report.duration
        if report.failed:
            status = "failed"
        elif status != "failed" and (report.skipped or report.when == "call"):
            status = report.outcome
        if report.when == "teardown":
            self.running.pop(key, None)
            if status in ("passed", "failed", "skipped"):
                send(key, status, timing=[round(duration * 1000), round(report.stop * 1000)])
        else:
            self.running[key] = (status, duration)
result = pytest.main(sys.argv[1:],plugins=[Reporter()])
${finish}
sys.exit(result)
`;
}
