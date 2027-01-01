# Python Test Explorer

Discover and run pytest tests, then review failures from the **Orca** sidebar on macOS. The panel follows the active workspace and runs pytest on the Mac that hosts the project.

<p align="center">
  <img src="docs/preview.png" alt="Python Test Explorer with a test tree and results" width="340" />
</p>

## What's new in 0.15.1

Remote runs now show live output in a dedicated **pytest** tab that stays open after completion, just like local runs. The sidebar keeps the test tree and status indicators. The 12,000-character limit on remote run output is gone. Terminal scrollback is managed by Orca.

### Added in 0.15.0

- **Paired Macs.** Switch to a remote Git worktree in Orca to use its files, Python environments and pytest installation automatically.
- **Tests directory.** Pick a directory with discovered tests in one click, see test counts, or browse other folders inside the workspace.
- **Interpreter checks.** If a saved interpreter disappears, the panel shows its path and offers **Switch to Auto**. It keeps your selection until you change it.
- **Workspace guidance.** The panel explains when no workspace is open, a connection is unsupported, a host is unavailable, or no Python project or tests were detected.

## Install

Requires macOS, Orca 1.4.323 or later, and a Python environment with pytest on the machine that runs the tests.

```sh
orca plugin install https://github.com/timofeevx/python-test-explorer
```

Review the permissions and follow Orca's approval prompt. Open **Python Test Explorer** in the right sidebar, then select a trusted Python workspace.

> **Trust your workspace before enabling discovery.** This plugin runs a trusted Node.js worker with your user account's access. Even `pytest --collect-only` can run project code when it imports tests and plugins. The worker uses `workspace:read`, `workspace:write`, `terminal:send` and `storage:own`.

## Run tests

1. Open a workspace. The panel checks for Python project files and runs collection if **Auto-discover tests on open** is enabled. Use **Update** to refresh manually. If the panel misses a deeply nested Python project, choose **Enable test discovery**.
2. Browse the tree or switch to the flat list of pytest node IDs. Filter by name, select individual tests or branches, or use **Select all** to select matching tests.
3. Choose **Run (N)**, **Run all** or the play button beside a row. Follow live progress, stop an active run or use **Retry (N)** to rerun failures.
4. Review outcomes, durations and timestamps. **Clear results** removes saved outcomes for the current suite. In local projects, the file icon opens the test definition in Orca.

The panel follows Orca's theme and supports English, Russian and automatic language selection. Orca stores preferences per workspace. Selections, tree expansion and results are separate for each tests directory.

## Run on a paired Mac

Install the plugin on the Mac where you use the sidebar. Pair the other Mac in Orca and open a trusted Git worktree on it. Both Macs need a running Orca with CLI support for paired environments and terminal cursors. The paired Mac also needs `/usr/bin/python3` for workspace and interpreter checks.

The plugin matches the active workspace ID against local workspaces first. For a paired worktree it requires a unique ID match and verifies the destination before running. Direct SSH workspaces are unsupported. If the paired Mac is unavailable, restore the connection and choose **Retry**. The plugin never falls back to running remote tests locally.

A run opens a **pytest** terminal tab with live output and the exit code. The tab stays open after the run. Orca’s terminal scrollback limit applies. Test status events travel separately, so the sidebar stays focused on the test tree. Collection runs in the background. If the connection drops, check the terminal on the paired Mac before retrying.

## Settings

### Python

**Auto** resolves Python on the workspace host each time you run tests, in this order.

1. `.venv/bin/python` at the workspace root.
2. `uv run --no-sync python` when the root contains `pyproject.toml` and uv is available.
3. `python3`.

You can select a detected interpreter or enter a path on the workspace host. The dropdown searches project and active environments, Poetry, Conda, Miniforge, virtualenvwrapper, pyenv, uv, Homebrew, Python.org and system installations. Version and pytest indicators use filesystem metadata and may be incomplete. Discovery does not execute the interpreters it finds.

### Tests directory

| Choice | What runs |
| --- | --- |
| **Auto · pytest discovery** | pytest runs without a directory argument and follows project rules such as `testpaths`. |
| A suggested folder, e.g. `tests/checkout` | Collection and **Run all** are limited to that directory. Individual runs and retries use workspace-relative node IDs. |
| **Other directories** | Browse folders in the active workspace. Click a name to select it or the arrow to explore its subfolders. |

Suggestions use counts from the last full collection in this session, or the current suite if no full collection is available. The dropdown skips shared parent directories to show the first meaningful split. Type a relative path to filter suggestions. Press Escape to cancel an edit.

Changing the directory keeps the working directory and Python environment at the workspace root. Choose **Auto** to restore the project's default discovery rules.

## Development

```sh
git clone https://github.com/timofeevx/python-test-explorer.git
cd python-test-explorer
orca plugin types .
orca plugin validate .
orca plugin check .
orca plugin test .
```

Use `orca plugin install .` to install a local build. To test the panel with a simulated Orca bridge, install Chrome and make `playwright-core` available to Node.js, then run the browser suite.

```sh
node tests/browser.cjs
```

To exercise the terminal transport, use Node.js with TypeScript support and pass the absolute path of a local Orca Git worktree with pytest in its `.venv`. The smoke test creates a disposable suite in a temporary directory and checks collection, selective execution, live output, retained terminal history and cancellation.

```sh
node tests/terminal.mjs /absolute/path/to/worktree
```

## License

[MIT](LICENSE)
