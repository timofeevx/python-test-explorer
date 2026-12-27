import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, mockHost, mountWorker, test } from "orca/testing";
import * as worker from "./worker";
function setup(hostId: string) {
  const host = mockHost({
    results: {
      "workspace.readContext": {
        workspaceId: "one",
        displayName: "demo",
        branch: "main",
        terminals: [],
      },
      "workspace.list": {
        workspaces: [
          {
            id: "one",
            name: "demo",
            path: "/project",
            hostId,
            kind: "folder",
            branch: "main",
          },
        ],
        truncated: false,
      },
      "workspace.open": { opened: true },
      "editor.open": { opened: true },
    },
  });
  return mountWorker(worker, { host });
}
test("Local project and editor requests from the HTML panel", async () => {
  const w = await setup("local");
  assert.deepEqual(await w.request("root"), { path: "/project" });
  assert.deepEqual(
    await w.request("open", {
      root: "/project",
      id: "tests/a.py::test_one",
      lang: "en",
    }),
    { opened: true },
  );
});
test("Remote workspace does not resolve to a local path", async () => {
  const w = await setup("ssh:host");
  assert.deepEqual(await w.request("root"), { path: "" });
});
test("Open a test below the saved pytest root", async () => {
  const w = await setup("local");
  assert.deepEqual(
    await w.request("open", {
      root: "/project/backend",
      id: "tests/a.py::test_one",
      lang: "en",
    }),
    { opened: true },
  );
});
test("Open the matching local project even when another project is focused", async () => {
  const opened: unknown[] = [];
  const host = mockHost({
    results: {
      "workspace.readContext": {
        workspaceId: "one",
        displayName: "demo",
        branch: "main",
        terminals: [],
      },
      "workspace.list": {
        truncated: false,
        workspaces: [
          {
            kind: "folder",
            branch: null,
            id: "one",
            name: "demo",
            path: "/repos/app",
            hostId: "local",
          },
          {
            kind: "folder",
            branch: null,
            id: "parent",
            name: "repos",
            path: "/repos",
            hostId: null,
          },
          {
            kind: "folder",
            branch: null,
            id: "remote",
            name: "demo",
            path: "/repos/app-tests/backend",
            hostId: "ssh:server",
          },
          {
            kind: "folder",
            branch: null,
            id: "two",
            name: "demo",
            path: "/repos/app-tests",
            hostId: "local",
          },
        ],
      },
      "workspace.open": (params: unknown) => {
        opened.push(params);
        return { opened: true };
      },
      "editor.open": (params: unknown) => {
        opened.push(params);
        return { opened: true };
      },
    },
  });
  const w = await mountWorker(worker, { host });
  for (const root of ["/repos/app", "/repos/app-tests/backend"]) {
    await w.request("open", {
      root,
      id: "tests/test_auth.py::TestLogin::test_ok[a/b]",
      lang: "ru",
    });
  }
  assert.deepEqual(opened, [
    { workspaceId: "one" },
    { workspaceId: "one", path: "tests/test_auth.py" },
    { workspaceId: "two" },
    { workspaceId: "two", path: "backend/tests/test_auth.py" },
  ]);
});
test("Do not open a sibling folder under the wrong project", async () => {
  const w = await setup("local");
  await assert.rejects(
    w.request("open", {
      root: "/project-other",
      id: "tests/a.py::test_one",
      lang: "ru",
    }),
    /Добавьте в Orca/,
  );
});
test("Positioned open uses the file owner, one-based coordinates and focus", () => {
  const file = "/project/tests/a file.py";
  assert.deepEqual(
    worker.positionArgs(file, "path:/project", { file, line: 42, column: 5 }),
    [
      "file",
      "open",
      "--path",
      file,
      "--worktree",
      "path:/project",
      "--line",
      "42",
      "--column",
      "5",
      "--focus",
      "--json",
    ],
  );
});
test("macOS folder picker separates paths from script and handles cancellation", async () => {
  const root = "/project/Папка 'тесты'";
  const invoke = (stdout: string) => async (cmd: string, args: string[]) => {
    assert.equal(cmd, "/usr/bin/osascript");
    assert.equal(args[1].includes(root), false);
    assert.equal(args[3], root);
    return { stdout, stderr: "" };
  };
  assert.deepEqual(await worker.chooseFolder(root, "ru", invoke("\n")), {
    path: null,
  });
  assert.deepEqual(
    await worker.chooseFolder(root, "en", invoke(root + "/\n")),
    { path: root },
  );
  assert.deepEqual(await worker.chooseFolder(root, "en", invoke("/\n")), {
    path: "/",
  });
});
test("listPythons discovers project venvs, toolchains and deduplicates standalone symlinks", () => {
  const base = mkdtempSync(join(tmpdir(), "orca-py-list-"));
  try {
    const makeExec = (file: string) => {
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, "#!/bin/sh\n");
      chmodSync(file, 0o755);
    };
    const home = join(base, "home");
    const project = join(base, "project");
    const sub = join(project, "backend");
    mkdirSync(sub, { recursive: true });
    // Standalone uv concrete + symlink alias
    const uvRealDir = join(
      home,
      ".local/share/uv/python/cpython-3.12.16-macos-aarch64-none",
    );
    const uvAliasDir = join(
      home,
      ".local/share/uv/python/cpython-3.12-macos-aarch64-none",
    );
    makeExec(join(uvRealDir, "bin/python3"));
    makeExec(join(uvRealDir, "bin/python3-config"));
    symlinkSync(uvRealDir, uvAliasDir);
    // Project .venv symlink pointing to uv python must NOT be collapsed into standalone uv
    mkdirSync(join(project, ".venv/bin"), { recursive: true });
    writeFileSync(
      join(project, ".venv/pyvenv.cfg"),
      "home = /uv\nversion = 3.12.16\n",
    );
    symlinkSync(
      join(uvRealDir, "bin/python3"),
      join(project, ".venv/bin/python"),
    );
    makeExec(join(project, ".venv/bin/pytest"));
    // Conda env + pyenv + poetry + homebrew
    makeExec(join(home, "miniconda3/envs/ml/bin/python"));
    writeFileSync(
      join(home, "miniconda3/envs/ml/pyvenv.cfg"),
      "version_info = 3.11.9.final.0\n",
    );
    makeExec(join(home, ".pyenv/versions/3.13.1/bin/python"));
    makeExec(
      join(
        home,
        "Library/Caches/pypoetry/virtualenvs/backend-xyz-py3.12/bin/python",
      ),
    );
    const brewBin = join(base, "homebrew/bin");
    makeExec(join(brewBin, "python3.12"));
    symlinkSync(join(brewBin, "python3.12"), join(brewBin, "python3"));
    const sysPy = join(base, "usr/bin/python3");
    makeExec(sysPy);

    const found = worker.listPythons(sub, project, {
      home,
      env: {},
      systemDirs: [brewBin],
      frameworkDir: join(base, "none"),
      systemPython: sysPy,
    });
    assert.deepEqual(
      found.map((x) => [x.label, x.version, x.pytest, x.path]),
      [
        ["project/.venv", "3.12.16", true, join(project, ".venv/bin/python")],
        [
          "poetry · backend-xyz-py3.12",
          "",
          false,
          join(
            home,
            "Library/Caches/pypoetry/virtualenvs/backend-xyz-py3.12/bin/python",
          ),
        ],
        [
          "conda · ml",
          "3.11.9",
          false,
          join(home, "miniconda3/envs/ml/bin/python"),
        ],
        [
          "pyenv · 3.13.1",
          "",
          false,
          join(home, ".pyenv/versions/3.13.1/bin/python"),
        ],
        ["uv · 3.12.16", "", false, join(uvRealDir, "bin/python3")],
        ["Homebrew · python3.12", "", false, join(brewBin, "python3.12")],
        ["System · python3", "", false, sysPy],
      ],
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
test("isPythonProject detects Python/pytest projects and ignores non-Python folders", () => {
  const base = mkdtempSync(join(tmpdir(), "orca-py-detect-"));
  try {
    const empty = join(base, "empty");
    const frontend = join(base, "frontend");
    const pyproj = join(base, "pyproj");
    const testsOnly = join(base, "tests-only");
    mkdirSync(empty, { recursive: true });
    mkdirSync(join(frontend, "scripts"), { recursive: true });
    writeFileSync(join(frontend, "package.json"), "{}");
    writeFileSync(join(frontend, "scripts/helper.py"), "print(1)\n");
    mkdirSync(pyproj, { recursive: true });
    writeFileSync(join(pyproj, "pyproject.toml"), "[project]\n");
    mkdirSync(join(testsOnly, "tests/api"), { recursive: true });
    writeFileSync(
      join(testsOnly, "tests/api/test_health.py"),
      "def test_ok(): pass\n",
    );

    assert.equal(worker.isPythonProject(empty), false);
    assert.equal(worker.isPythonProject(frontend), false);
    assert.equal(worker.isPythonProject(join(base, "missing")), false);
    assert.equal(worker.isPythonProject(pyproj), true);
    assert.equal(worker.isPythonProject(testsOnly), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
