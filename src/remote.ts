import { discovery } from "./discovery.ts";
import { pytestScript } from "./pytest.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gzipSync, gunzipSync } from "node:zlib";
import { randomUUID } from "node:crypto";

const execute = promisify(execFile);
export async function cli(env: string, ...args: string[]) {
  const bin =
    process.env.ORCA_CLI_COMMAND ||
    "/Applications/Orca.app/Contents/Resources/bin/orca";
  const { stdout } = await execute(
    bin,
    [...args, ...(env ? ["--environment", env] : []), "--json"],
    { timeout: 20000, maxBuffer: 8388608 },
  ).catch((e) => {
    if (e.stdout) return e;
    throw e;
  });
  const data = JSON.parse(stdout);
  if (!data.ok) throw Error(data.error?.message || "Orca CLI failed");
  return data.result;
}
export async function targets() {
  const { environments } = await cli("", "environment", "list");
  return Promise.all(
    environments.map(async ({ id: env, name }: any) => {
      try {
        const { worktrees } = await cli(env, "worktree", "list");
        return {
          name,
          env,
          trees: worktrees
            .filter((w: any) => w.hostId === "local")
            .map(({ id, path, branch }: any) => ({ id, path, branch })),
        };
      } catch (e) {
        return { name, env, trees: [], error: String(e) };
      }
    }),
  );
}
function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}
// Send batches over the terminal stream. Sequence numbers detect dropped scrollback
// and let us ignore the last line repeated by a cursor read.
export function command(
  root: string,
  python: string,
  args: string[],
  tag: string,
  lang = "en",
) {
  const collect = args.includes("--collect-only");
  const reporter = `
import gzip, base64
batch = []
seq = 0
def flush():
    global seq
    payload = base64.b64encode(gzip.compress(json.dumps(batch).encode())).decode()
    os.write(${collect ? 1 : 3}, (chr(10)+"${tag}"+str(seq)+":"+payload+chr(10)).encode())
    seq += 1
    batch.clear()
def send(key, status, location=None, timing=None):
    batch.append([key,status,location,timing])
    if status != "ready" or len(batch)>=100:
        flush()
`;
  const code = pytestScript(reporter, "flush()");
  const runner = python
    ? `py=(${quote(python)})
exe=${quote(python)}
if [[ "$exe" != */* ]]; then exe=$(type -P -- "$exe"); fi
if [[ ! -f "$exe" || ! -x "$exe" ]]; then printf '\\n${tag}missing:1\\n'; exit 126; fi`
    : `
if [[ -x .venv/bin/python ]]; then py=(.venv/bin/python)
elif [[ -f pyproject.toml ]] && command -v uv >/dev/null; then py=(uv run --no-sync python)
else py=(python3); fi`;
  const invoke = `"${"${py[@]}"}" -u -c ${quote(code)} ${args.map(quote).join(" ")} </dev/null`;
  // Only the private control terminal carries progress frames. The visible
  // terminal reads a one-shot FIFO, so its scrollback survives worker cleanup.
  const live = `
dir=$(/usr/bin/mktemp -d /tmp/orca-pytest.XXXXXXXX) || exit 2
trap '/bin/unlink "$dir/out" 2>/dev/null; /bin/rmdir "$dir"' EXIT
/usr/bin/mkfifo "$dir/out" || exit 2
printf '\\n${tag}output:%s\\n' "$dir/out"
{
  /bin/unlink "$dir/out"
  /bin/rmdir "$dir"
  trap - EXIT
  printf 'pytest · %s\\n\\n' "$PWD"
  ${invoke}
  status=$?
  printf '\\npytest · ${lang === "ru" ? "код выхода" : "exit code"} %s\\n' "$status"
  exit "$status"
} 3>&1 >"$dir/out" 2>&1`;
  const shell = `cd -- ${quote(root)} || exit 2
${runner}
${collect ? "exec " + invoke : live}`;
  const data = gzipSync(shell).toString("base64");
  if (data.length > 96000) throw Error("Selection too large for Orca terminal");
  return `printf %s '${data}' | /usr/bin/base64 -D | gzip -dc | /bin/bash; printf '\\n${tag}exit:%s\\n' "$?"`;
}

export async function runRemote(
  target: { env: string; id: string; path?: string },
  root: string,
  python: string,
  args: string[],
  signal: AbortSignal,
  progress: (running: string[], completed: any[]) => void,
  lang = "en",
  onOutput?: (handle: string, focused: boolean) => void,
) {
  const tag = "PTE" + randomUUID().replaceAll("-", "");
  const { env, id } = target;
  const { terminal } = await cli(
    env,
    "terminal",
    "create",
    "--worktree",
    "id:" + id,
    "--title",
    "pytest events",
    "--command",
    command(root, python, args, tag, lang),
  );
  const handle = ["--terminal", terminal.handle];
  const rows = new Map<string, any[]>(),
    running = new Set<string>();
  let outputOpened = false;
  let cursor = "",
    seq = 0,
    log = "",
    started = Date.now();
  try {
    while (!signal.aborted) {
      await new Promise((r) => setTimeout(r, 350));
      const { terminal: t } = await cli(
        env,
        "terminal",
        "read",
        ...handle,
        "--limit",
        "1000",
        ...(cursor ? ["--cursor", cursor] : []),
      );
      cursor = t.nextCursor;
      const completed: any[] = [];
      for (const line of t.tail) {
        if (!line.startsWith(tag)) {
          if (!line.includes("base64 -D"))
            log = (log + line + "\n").slice(-12000);
          continue;
        }
        const [index, data] = line.slice(tag.length).split(":");
        if (index === "output") {
          if (outputOpened || signal.aborted) continue;
          if (!/^\/tmp\/orca-pytest\.[a-zA-Z0-9]{8}\/out$/.test(data))
            throw Error("Invalid pytest output pipe");
          const { terminal: tab } = await cli(
            env,
            "terminal",
            "create",
            "--worktree",
            "id:" + id,
            "--title",
            "pytest",
            "--command",
            `LC_ALL=C /usr/bin/tr -d '\\000-\\010\\013-\\037\\177' < ${quote(data)}`,
          );
          outputOpened = true;
          const focus = await cli(
            env,
            "terminal",
            "switch",
            "--terminal",
            tab.handle,
          ).then(
            (r) => Boolean(r.focus?.navigated),
            () => false,
          );
          onOutput?.(tab.handle, focus);
          continue;
        }
        if (index === "missing") return { missingPython: true };
        if (index === "exit" && /^\d+$/.test(data)) {
          const code = Number(data);
          if (!seq && !code) throw Error("Missing pytest events");
          if (completed.length) progress([...running], completed);
          return {
            code,
            results: [...rows.values()],
            log: outputOpened ? "" : log,
          };
        }
        if (Number(index) < seq) continue;
        if (Number(index) !== seq)
          throw Error("Orca terminal skipped pytest events");
        const batch = JSON.parse(
          gunzipSync(Buffer.from(data, "base64"), {
            maxOutputLength: 8388608,
          }).toString(),
        );
        seq++;
        for (const [key, status, location, timing] of batch) {
          if (status === "running") {
            running.add(key);
            continue;
          }
          running.delete(key);
          if (status === "finished") continue;
          const old = rows.get(key);
          if (old?.[1] !== "failed")
            rows.set(key, [key, status, location ?? old?.[2] ?? null, timing]);
          if (timing) completed.push([key, status, ...timing]);
        }
      }
      if (completed.length || running.size) progress([...running], completed);
      if (t.status !== "running" || (!seq && Date.now() - started > 180000))
        throw Error("Remote pytest did not respond\n" + log);
    }
    throw Error("Stopped");
  } finally {
    await cli(env, "terminal", "close", ...handle).catch((e) => {
      throw Error(
        "Could not close remote pytest terminal " +
          terminal.handle +
          "; check whether tests are still running. " +
          String(e),
      );
    });
  }
}

// List entries on the paired Mac without importing the project's Python code.
export async function inspectRemote(
  target: { env: string; id: string; path: string },
  root: string,
  mode: "folders" | "pythons" | "check" | "project",
  markers: string[] = [],
) {
  const tag = "PTE" + randomUUID().replaceAll("-", "");
  const script =
    (mode === "project"
      ? `
import os, sys, json, gzip, base64, fnmatch, itertools
base = sys.argv[1]
def has_tests(path, depth):
    if not os.path.isdir(path):
        return False
    with os.scandir(path) as entries:
        for e in itertools.islice(entries, 200):
            if e.name == "conftest.py" or fnmatch.fnmatchcase(e.name,"test_*.py") or fnmatch.fnmatchcase(e.name,"*_test.py"):
                return True
            if depth and not e.name.startswith(".") and e.name not in ("node_modules","build","dist","__pycache__") and e.is_dir(follow_symlinks=False) and has_tests(e.path, depth-1):
                return True
    return False
try:
    result = dict(isPython=any(os.path.exists(os.path.join(base, name)) for name in ${JSON.stringify(markers)}) or has_tests(base,0) or any(has_tests(os.path.join(base, d),1) for d in ("tests","test")))
except OSError as e:
    result = dict(error=str(e))
`
      : mode === "check"
        ? `
import os, sys, shutil, json, gzip, base64
os.chdir(sys.argv[1])
result = dict(available=shutil.which(sys.argv[2]) is not None)
`
        : mode === "pythons"
          ? discovery
          : `
import os, sys, json, base64, gzip
base, path = map(os.path.realpath, sys.argv[1:3])
try:
    if os.path.commonpath([base,path]) != base: raise ValueError("Outside worktree")
    with os.scandir(path) as entries:
        folders=sorted(e.name for e in entries if e.is_dir(follow_symlinks=False) and e.name != ".git")
    result=dict(folders=folders)
except Exception as e:
    result=dict(error=str(e))
`) +
    `
print(chr(10)+sys.argv[3]+base64.b64encode(gzip.compress(json.dumps(result).encode())).decode())
`;
  const source = gzipSync(script).toString("base64");
  const cmd = `printf %s '${source}' | /usr/bin/base64 -D | gzip -dc | /usr/bin/python3 -I -S - ${quote(target.path)} ${quote(root)} ${tag}`;
  const { terminal } = await cli(
    target.env,
    "terminal",
    "create",
    "--worktree",
    "id:" + target.id,
    "--title",
    "pytest " + mode,
    "--command",
    cmd,
  );
  const handle = ["--terminal", terminal.handle];
  try {
    for (let i = 0; i < 25; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const { terminal: t } = await cli(
        target.env,
        "terminal",
        "read",
        ...handle,
      );
      const line = t.tail.find((s: string) => s.startsWith(tag));
      if (!line) continue;
      const result = JSON.parse(
        gunzipSync(Buffer.from(line.slice(tag.length), "base64"), {
          maxOutputLength: 8388608,
        }).toString(),
      );
      if (result.error) throw Error(result.error);
      return result;
    }
    throw Error("Could not retrieve remote " + mode);
  } finally {
    await cli(target.env, "terminal", "close", ...handle);
  }
}
