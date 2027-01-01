import { runRemote, cli } from "../src/remote.ts";
import fs from "node:fs";
import assert from "node:assert/strict";
// Smoke test the terminal transport on this Mac with a disposable suite.
// Pass the absolute path of an Orca worktree with pytest in .venv.
const w = (await cli("local", "worktree", "list")).worktrees.find(
  (w) => w.path === process.argv[2],
);
assert.ok(w, "Pass a local Orca worktree path");
const root = fs.mkdtempSync("/tmp/pte-");
fs.symlinkSync(w.path + "/.venv", root + "/.venv");
fs.writeFileSync(
  root + "/test_probe.py",
  `import pytest, time
@pytest.mark.parametrize("i", range(1500))
def test_remote(i): assert i != 2
def test_stop(): time.sleep(12)
`,
);
const controller = new AbortController();
const run = (...args) =>
  runRemote(
    { env: "local", id: w.id },
    root,
    "",
    ["-q", "--color=no", ...args],
    controller.signal,
    (r) => {
      if (r.some((x) => x.endsWith("test_stop"))) controller.abort();
    },
  );
try {
  const found = await run("--collect-only");
  console.log("collect", found.code, found.results.length);
  assert.equal(found.results.length, 1501);
  const selected = await run("--", found.results[0][0], found.results[2][0]);
  console.log(
    "selected",
    selected.results.map((row) => row[1]),
  );
  assert.deepEqual(
    selected.results.map((x) => x[1]),
    ["passed", "failed"],
  );
  await assert.rejects(run("--", "test_probe.py::test_stop"), /Stopped/);
  console.log("stop OK");
} finally {
  fs.rmSync(root, { recursive: true });
}
