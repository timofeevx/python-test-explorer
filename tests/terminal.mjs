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
def test_remote(i):
    if i == 0:
        print("LIVE-START", flush=True)
        time.sleep(2)
        print(("x"*100+chr(10))*150)
    assert i != 2
def test_stop(): time.sleep(12)
`,
);
const controller = new AbortController();
const tabs = [];
const output = async () =>
  (
    await cli(
      "local",
      "terminal",
      "read",
      "--terminal",
      tabs[0],
      "--limit",
      "1000",
    )
  ).terminal.tail.join("\n");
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
    "en",
    (handle) => tabs.push(handle),
  );
try {
  const found = await run("--collect-only");
  console.log("collect", found.code, found.results.length);
  assert.equal(found.results.length, 1501);
  assert.equal(tabs.length, 0);
  const job = run("-s", "--", found.results[0][0], found.results[2][0]);
  const deadline = Date.now() + 7000;
  while (!tabs.length && Date.now() < deadline)
    await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 500));
  const live = await output();
  const selected = await job;
  const transcript = await output();
  console.log(
    "live",
    live.includes("LIVE-START"),
    "chars",
    transcript.length,
    transcript.slice(-140),
  );
  assert.match(live, /LIVE-START/);
  assert.doesNotMatch(live, /exit code/);
  assert.equal(selected.log, "");
  assert.ok(transcript.length > 12000);
  assert.match(transcript, /LIVE-START/);
  assert.match(transcript, /pytest · exit code 1/);
  assert.doesNotMatch(transcript, /PTE[a-f0-9]{32}/);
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
  for (const tab of tabs)
    await cli("local", "terminal", "close", "--terminal", tab);
  fs.rmSync(root, { recursive: true });
}
