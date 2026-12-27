# Python Test Explorer

A `pytest` test explorer panel for local projects in **Orca** (`>=1.4.323`) on macOS.

<p align="center">
  <img src="docs/preview.png" alt="Python Test Explorer panel" width="340" />
</p>

## Features

- **Automatic test discovery** — discovers tests via `pytest --collect-only` when opening or switching to a local Python project. Non-Python projects are detected automatically and skipped without errors; you can enable or disable the plugin per project at any time.
- **Tree & flat list views** — browse tests grouped by `folder → file → class → test` or as a flat list of pytest node IDs, with continuous scrolling and persistent branch expansion per project.
- **Flexible selection & filtering** — click a branch row to expand/collapse, click a test row or checkbox to select, filter by name, and use **Select all** (filter-aware), **Unselect**, and **Run (N)**.
- **Live execution & results** — runs pytest in a dedicated `pytest` terminal tab with live streaming output and summary. Running tests show a spinner in the tree (propagated to collapsed parent branches); completed outcomes (`✓` passed, `×` failed, `⊘` skipped, `○` not run) along with duration and timestamp persist across restarts, with one-click **Retry (N)** for failed tests and **Clear results**.
- **Jump to test definition** — click the file icon next to any test (revealed on hover or via keyboard `Tab`) to focus its owning Orca project and open the source file directly at the test's `def` line and column, including decorated, async, and parametrized tests.
- **Smart Python interpreter combobox** — auto-detects local `.venv`/`venv`, Poetry, Conda/Miniforge, pyenv, `uv`, Homebrew, and system Python interpreters (with version and `pytest` detection), while still allowing manual path input.
- **Per-project settings & localization** — project folder (with macOS folder picker), Python interpreter, auto-discovery, list view, branch state, selection, and UI language (**Automatic (Orca)**, **English**, **Русский**) are stored locally in Orca's plugin storage without modifying your repository.
- **Orca theme integration** — adapts automatically to Orca's active light/dark and custom themes.

## Installation

Install directly from GitHub in Orca:

```sh
orca plugin install https://github.com/timofeevx/python-test-explorer
```

Or from a local clone:

```sh
git clone git@github.com:timofeevx/python-test-explorer.git
cd python-test-explorer
orca plugin install .
```

Review the requested permissions (`workspace:read`, `workspace:write`, `terminal:send`, `storage:own`) and approve the plugin, then open **Python Test Explorer** in Orca's right sidebar.

> **Security note:** `pytest --collect-only` imports test modules in your project. Only enable the plugin in trusted projects.

## Interpreter Resolution

When **Python** is set to **Auto**, the plugin resolves the interpreter in this order:

1. `<project>/.venv/bin/python`
2. `uv run --no-sync python` (when `pyproject.toml` exists and `uv` is installed)
3. `python3`

You can also pick any detected environment from the **Python** dropdown in Settings or enter a custom executable path.

## Development & Testing

Validate the manifest and run unit tests:

```sh
orca plugin validate .
orca plugin check .
orca plugin test .
```

Run the Playwright browser UI tests (requires Node.js, Chrome, and `playwright-core`):

```sh
node tests/browser.cjs
```

## License

[MIT](LICENSE)
