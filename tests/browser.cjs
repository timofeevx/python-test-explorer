// Run with Node, playwright-core and Chrome. The Orca bridge is stubbed.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const { join } = require("node:path");
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 620 },
    });
    page.setDefaultTimeout(3000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const ids = [
      "tests/api/test_users.py::TestUsers::test_create",
      "tests/api/test_users.py::TestUsers::test_delete[one/two::three]",
      "tests/api/test_orders.py::test_checkout",
      "tests/test_dates.py::test_day",
    ];
    await page.addInitScript((ids) => {
      let path = "/project",
        last;
      window.removeTest = (id) => ids.splice(ids.indexOf(id), 1);
      window.largeSuite = () => {
        ids.splice(
          0,
          ids.length,
          ...Array.from(
            { length: 250 },
            (_, i) => "test_many.py::test_" + String(i).padStart(3, "0"),
          ),
        );
      };
      window.calls = [];
      window.prefs = JSON.parse(sessionStorage.getItem("prefs") || "{}");
      window.orca = {
        locale: "en-US",
        on: (event, cb) =>
          (window.switchTo = (name) => {
            path = name;
            cb({ context: { workspaceId: name } });
          }),
        storage: {
          get: (key) => prefs[key],
          set: (key, v) => {
            prefs[key] = v;
            sessionStorage.setItem("prefs", JSON.stringify(prefs));
          },
        },
        plugin: {
          on: (name, cb) => {
            if (name === "pytest.progress") window.progress = cb;
          },
          request: async (name, arg) => {
            if (name === "is-python-project")
              return { isPython: arg.root !== "/frontend" };
            if (name === "check-python") return {available: arg.python !== "/missing/python"};
            if (name === "list-pythons" && window.holdPythons)
              await new Promise(resolve => { window.finishPythons = resolve; });
            if (name === "list-pythons")
              return {
                pythons: [
                  {
                    path: arg.root + "/.venv/bin/python",
                    label: ".venv",
                    version: "3.12.16",
                    pytest: true,
                  },
                  {
                    path: "/opt/homebrew/bin/python3.12",
                    label: "Homebrew · python3.12",
                    version: "",
                    pytest: false,
                  },
                  {
                    path: "/usr/bin/python3",
                    label: "System · python3",
                    version: "",
                    pytest: false,
                  },
                ],
              };
            if (name === "inspect-folder") {
              if (window.holdDialog)
                return new Promise((resolve) => {
                  window.resolveDialog = () => resolve({ folders: [] });
                });
              return { folders: arg.root.endsWith("/tests") ? ["checkout", "catalog"] : ["backend", "tests"] };
            }
            if (name === "root" && path === "offline") throw Error("Offline");
            if (name === "root" && path === "ssh") return {path:"", unsupported:true};
            if (name === "root" && path === "remote-frontend") return {path:"/frontend",target:{key:"paired-ui",path:"/frontend"}};
            if (name === "root") return path === "remote"
              ? {path: "/project", target: {name:"Mini", path:"/project", key:"paired-1"}}
              : {path};
            if (name === "run") {
              if (arg.python === "/missing/python") return {missingPython: true};
              last = arg;
              calls.push(arg);
              return { token: 1 };
            }
            if (name === "open") {
              calls.push(arg);
              return {};
            }
            if (name === "wait" && window.hold)
              return new Promise((resolve) => {
                window.finish = resolve;
              });
            if (name === "stop") {
              window.hold = false;
              window.finish({ results: [], code: null, log: "" });
              return { ok: true };
            }
            if (name === "wait" && path === "/empty-suite")
              return { results: [], code: 5, log: "no tests ran" };
            if (name === "wait" && path === "/no-pytest")
              return { results: [], code: 1, log: "ModuleNotFoundError: No module named 'pytest'" };
            if (name === "wait" && window.collectionError)
              return { results: [], code: 2, log: "error" };
            if (name === "wait")
              return {
                results: (last.ids.length ? last.ids : (last.remote && window.pairedSuite) || ids).map((id) => [
                  id,
                  last.collect ? "ready" : (window.outcomes?.[id] ?? "failed"),
                  { file: path + "/" + id.split("::")[0], line: 42, column: 5 },
                  last.collect ? null : [1234, 1700000000000],
                ]),
                code: last.collect ? 0 : 1,
                log: "traceback",
              };
          },
        },
      };
    }, ids);
    await page.goto(pathToFileURL(join(__dirname, "../src/panel.html")).href);
    const key = (name) => page.locator('[data-key="' + name + '"]');
    const click = (name) => key(name).click();
    const pick = async (name, value) => {
      await click(name);
      await click(name + "-opt:" + value);
    };
    await page.waitForSelector("#list");
    assert.deepEqual(
      await page.evaluate(() => calls.map((c) => [c.root, c.collect])),
      [["/project", true]],
    );
    await page.evaluate(() => {
      switchTo("/project");
      switchTo("/project");
    });
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(() => calls.length), 1);
    assert.equal(await key("find").textContent(), "");
    assert.equal(await key("find").getAttribute("title"), "Update");
    assert.equal(await page.locator("#note").textContent(), "Tests found · 4");
    const findBox = await key("find").boundingBox();
    const noteBox = await page.locator("#note").boundingBox();
    const settingsBox = await key("settings").boundingBox();
    assert.ok(
      noteBox.x > findBox.x + findBox.width && noteBox.x < settingsBox.x,
    );
    assert.ok(
      Math.abs(
        noteBox.y + noteBox.height / 2 - (findBox.y + findBox.height / 2),
      ) < 2,
    );
    const controls = page.locator(".test-controls button");
    assert.deepEqual(
      await controls.evaluateAll((buttons) =>
        buttons.map((b) => b.dataset.key),
      ),
      ["all", "retry", "clear-results"],
    );
    assert.equal(await key("clear").textContent(), "Unselect");
    assert.deepEqual(
      await page
        .locator(".selection-controls button")
        .evaluateAll((buttons) => buttons.map((b) => b.dataset.key)),
      ["selected", "select-all", "clear"],
    );
    assert.ok(
      (await key("filter").boundingBox()).y <
        (await key("select-all").boundingBox()).y,
    );
    assert.equal(
      (await key("select-all").boundingBox()).y,
      (await key("selected").boundingBox()).y,
    );
    await key("filter").fill("TEST_USERS");
    await click("collapse");
    await click("select-all");
    assert.equal(await key("selected").textContent(), "Run (2)");
    assert.equal(await key("select-all").isDisabled(), true);
    await key("filter").fill("no-match");
    assert.equal(await key("select-all").isDisabled(), true);
    await key("filter").fill("checkout");
    await click("select-all");
    assert.equal(await key("selected").textContent(), "Run (3)");
    assert.match(await page.locator("#hint").textContent(), /2/);
    await key("filter").fill("");
    await click("select-all");
    assert.equal(await key("selected").textContent(), "Run (4)");
    await click("clear");
    assert.equal(
      (await key("retry").boundingBox()).y,
      (await key("clear-results").boundingBox()).y,
    );
    await page.setViewportSize({ width: 640, height: 620 });
    assert.equal(
      (await key("all").boundingBox()).y,
      (await key("clear-results").boundingBox()).y,
    );
    await page.setViewportSize({ width: 320, height: 620 });
    const branch = (id) => key("pick:" + id).locator("../..");
    const file = "tests/api/test_users.py";
    const group = file + "::TestUsers";
    await branch("tests").locator(".name").click();
    assert.equal(await key("pick:" + file).count(), 0);
    await branch("tests").locator(".field").click();
    await branch(file).locator(".name").click();
    await branch(group).locator(".name").click();
    assert.equal(await key("pick:" + ids[0]).isVisible(), true);
    await branch(ids[0]).locator(".name").click();
    assert.equal(await key("pick:" + ids[0]).isChecked(), true);
    assert.equal(await key("selected").textContent(), "Run (1)");
    await branch(ids[0]).hover();
    await click("file:" + ids[0]);
    assert.equal(await key("pick:" + ids[0]).isChecked(), true);
    await branch(ids[0]).locator(".name").click();
    assert.equal(await key("pick:" + ids[0]).isChecked(), false);
    assert.equal(await key("selected").isDisabled(), true);
    await click("pick:" + group);
    assert.equal(await key("pick:" + ids[0]).isChecked(), true);
    await branch(file).locator(".name").click();
    assert.equal(await key("pick:" + group).count(), 0);
    await click("toggle:" + file);
    assert.equal(await key("pick:" + ids[0]).isChecked(), true);
    await branch(file).hover();
    await click("file:" + file);
    assert.equal(await key("pick:" + group).isVisible(), true);
    await click("clear");
    await click("expand");
    await page.mouse.move(2, 2);
    const row = key("pick:" + ids[0]).locator("../.."),
      nextRow = key("pick:" + ids[1]).locator("../.."),
      actions = row.locator(".actions");
    const beforeHover = await row.boundingBox();
    const nextBeforeHover = await nextRow.boundingBox();
    const branchBox = await branch(file).boundingBox();
    assert.equal(beforeHover.height, branchBox.height);
    assert.equal(await actions.isVisible(), false);
    await row.hover();
    assert.equal(await actions.isVisible(), true);
    assert.equal(await page.locator(".actions:visible").count(), 1);
    assert.equal((await row.boundingBox()).height, beforeHover.height);
    assert.equal((await nextRow.boundingBox()).y, nextBeforeHover.y);
    await page.mouse.move(1, 1);
    assert.equal(await actions.isVisible(), false);
    await click("pick:" + ids[0]);
    await page.mouse.move(1, 1);
    assert.equal(await actions.isVisible(), false);
    await click("clear");
    await page.mouse.move(1, 1);
    await key("pick:" + ids[0]).focus();
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(() => document.activeElement.dataset.key),
      "run:" + ids[0],
    );
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(() => document.activeElement.dataset.key),
      "file:" + ids[0],
    );
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => calls.at(-1).id), ids[0]);
    assert.deepEqual(await page.evaluate(() => calls.at(-1).location), {
      file: "/project/tests/api/test_users.py",
      line: 42,
      column: 5,
    });
    await click("run:" + ids[0]);
    assert.deepEqual(await page.evaluate(() => calls.at(-1).ids), [ids[0]]);
    assert.equal(await page.locator("pre").count(), 0);
    await click("retry");
    assert.deepEqual(await page.evaluate(() => calls.at(-1).ids), [ids[0]]);
    await click("pick:tests/api/test_users.py::TestUsers");
    await click("pick:" + ids[1]);
    await click("pick:" + ids[2]);
    assert.equal(
      await key("pick:tests").evaluate((e) => e.indeterminate),
      true,
    );
    await click("selected");
    assert.deepEqual(
      await page.evaluate(() => calls.at(-1).ids.sort()),
      [ids[0], ids[2]].sort(),
    );
    await key("filter").fill("delete");
    assert.match(await page.locator("#hint").textContent(), /2/);
    await key("filter").fill("");
    assert.equal(await key("test-view").count(), 0);
    await page.evaluate(() => { window.holdPythons = true; });
    await click("settings");
    assert.equal(await key("python").getAttribute("placeholder"), "Finding interpreters…");
    assert.equal(await key("python-toggle").locator(".spinner").isVisible(), true);
    const duringSearch = await key("root").boundingBox();
    await page.evaluate(() => { window.holdPythons = false; window.finishPythons(); });
    await page.waitForSelector('#python[aria-busy="false"]');
    assert.deepEqual(await key("root").boundingBox(), duringSearch);
    assert.match(await key("python").getAttribute("placeholder"), /^Auto/);
    assert.equal(await key("python-toggle").locator(".spinner").isVisible(), false);
    assert.equal(await key("root").getAttribute("placeholder"), "Auto · pytest discovery");
    const folderBox = await key("root").boundingBox();
    const autoBox = await key("autoDiscover").boundingBox();
    const pyBox = await key("python").boundingBox();
    assert.ok(pyBox.y < folderBox.y && folderBox.y < autoBox.y);
    assert.equal(await key("python-preset").count(), 0);
    assert.equal(await key("browse-python").count(), 0);
    await click("python-toggle");
    await page.waitForFunction(
      () => document.querySelectorAll(".combo-item").length === 4,
    );
    assert.deepEqual(
      await page
        .locator(".combo-item-head span:first-child")
        .evaluateAll((els) => els.map((e) => e.textContent)),
      [
        "Auto",
        ".venv · 3.12.16 · pytest",
        "Homebrew · python3.12",
        "System · python3",
      ],
    );
    const beforePick = await page.evaluate(() => calls.length);
    await click("python-opt:/project/.venv/bin/python");
    assert.equal(await key("python").inputValue(), "/project/.venv/bin/python");
    assert.equal(await key("python-menu").count(), 0);
    await page.waitForFunction((n) => calls.length > n, beforePick);
    await click("python-toggle");
    assert.equal(await page.locator(".combo-item").count(), 4);
    assert.equal(
      await key("python-opt:/project/.venv/bin/python")
        .locator(".combo-check")
        .textContent(),
      "✓",
    );
    if (process.env.PREVIEW_OPEN)
      await page.screenshot({ path: process.env.PREVIEW_OPEN });
    await page.keyboard.press("Escape");
    assert.equal(await key("python-menu").count(), 0);
    await page.keyboard.press("ArrowDown");
    assert.equal(await key("python-menu").count(), 1);
    const beforeAuto = await page.evaluate(() => calls.length);
    await page.keyboard.press("Enter");
    assert.equal(await key("python").inputValue(), "");
    await page.waitForFunction((n) => calls.length > n, beforeAuto);
    await key("python").fill("brew");
    assert.equal(await page.locator(".combo-item").count(), 1);
    await key("python").fill("");
    await page.keyboard.press("Escape");
    await page.evaluate(() => { window.holdDialog = true; });
    await click("browse-folder");
    assert.equal(await key("root-opt:tests").locator(".folder-count").textContent(), "4");
    assert.equal(await key("browse-folder").getAttribute("aria-busy"), "false");
    await click("root-opt:/");
    assert.equal(await key("browse-folder").getAttribute("aria-busy"), "true");
    assert.equal(await key("browse-folder").locator(".spinner").isVisible(), true);
    assert.equal(await key("python-toggle").isDisabled(), false);
    await page.evaluate(() => { window.holdDialog = false; window.resolveDialog(); });
    await page.waitForSelector('#root[aria-busy="false"]');
    assert.deepEqual(await key("autoDiscover").boundingBox(), autoBox);
    await key("root").fill("test_users");
    await page.keyboard.press("Escape");
    assert.equal(await key("root").inputValue(), "");
    await click("root");
    await key("root").fill("api");
    assert.equal(await key("root-opt:tests/api").isVisible(), true);
    await page.keyboard.press("Escape");
    assert.equal(await key("root-menu").count(), 0);
    assert.equal(await page.locator("select").count(), 0);
    assert.equal(await page.locator(".settings-group").count(), 5);
    const disableBox = await key("disable-project").boundingBox();
    const viewBox = await key("test-view").boundingBox();
    assert.ok(disableBox.y > viewBox.y);
    assert.equal(
      await key("disable-project").textContent(),
      "Disable plugin for current project",
    );
    await click("language-label");
    assert.equal(await key("language-menu").count(), 0);
    await click("test-view-label");
    assert.equal(await key("test-view-menu").count(), 0);
    await click("python-label");
    assert.equal(await key("python-menu").count(), 0);
    assert.equal(
      await page.evaluate(() => document.activeElement?.dataset?.key ?? ""),
      "",
    );
    assert.equal(
      await page.getByLabel("Test list view").getAttribute("data-value"),
      "tree",
    );
    await click("language");
    assert.equal(await key("language-menu").count(), 1);
    assert.equal(
      await key("language-opt:auto").locator(".combo-check").textContent(),
      "✓",
    );
    if (process.env.PREVIEW_LANG)
      await page.screenshot({ path: process.env.PREVIEW_LANG });
    await page.keyboard.press("Escape");
    assert.equal(await key("language-menu").count(), 0);
    await pick("test-view", "flat");
    assert.equal(await page.locator(".row").count(), 4);
    assert.equal(await key("expand").count(), 0);
    await pick("language", "ru");
    assert.equal(await key("find").textContent(), "");
    assert.equal(await key("find").getAttribute("title"), "Обновить");
    assert.equal(await page.locator("#note").textContent(), "Найдено 4");
    assert.equal(await key("clear").textContent(), "Снять выбор");
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      320,
    );
    await key("python").fill("/sample/python");
    assert.equal(await key("python-menu").count(), 0);
    assert.equal(await key("python").inputValue(), "/sample/python");
    assert.equal(await key("root").inputValue(), "");
    await page.evaluate(() => switchTo("/other"));
    await page.waitForFunction(
      () => calls.at(-1)?.root === "/other" && calls.at(-1).collect,
    );
    assert.equal(await key("python").inputValue(), "");
    await page.evaluate(() => switchTo("/project"));
    await page.waitForSelector("#list");
    assert.equal(await key("python").inputValue(), "/sample/python");
    await pick("language", "auto");
    assert.equal(await key("find").getAttribute("title"), "Update");
    assert.equal(await page.locator("#note").textContent(), "Tests found · 4");
    await pick("test-view", "tree");
    await click("expand");
    await key("pick:" + ids[1]).hover();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      320,
    );
    if (process.env.PREVIEW)
      await page.screenshot({ path: process.env.PREVIEW });
    await click("settings");
    await page.evaluate(() => largeSuite());
    await click("find");
    await click("expand");
    const list = page.locator("#list");
    assert.equal(await list.locator(".row").count(), 251);
    assert.equal(await page.locator("#pagination").count(), 0);
    const filterY = (await key("filter").boundingBox()).y;
    const bottom = await list.evaluate((e) => {
      e.scrollTop = e.scrollHeight;
      return e.scrollTop;
    });
    assert.ok(bottom > 0);
    await click("pick:test_many.py::test_249");
    assert.equal(await list.evaluate((e) => e.scrollTop), bottom);
    assert.equal((await key("filter").boundingBox()).y, filterY);
    await key("filter").fill("test_0");
    assert.equal(await list.evaluate((e) => e.scrollTop), 0);
    await key("filter").fill("");
    await click("expand");
    assert.equal(await key("pick:test_many.py::test_249").isChecked(), true);
    await click("settings");
    await click("browse-folder");
    await click("root-opt:/");
    await click("root-opt:backend");
    assert.equal(await key("root").inputValue(), "backend");
    await pick("language", "ru");
    await click("find");
    await pick("test-view", "flat");
    await page.reload();
    await click("settings");
    assert.equal(await key("find").getAttribute("title"), "Обновить");
    assert.equal(await key("root").inputValue(), "backend");
    assert.equal(await key("python").inputValue(), "/sample/python");
    await page.waitForSelector("#list");
    assert.deepEqual(
      await page.evaluate(() =>
        calls.map((c) => [c.root, c.directory, c.python, c.collect]),
      ),
      [["/project", "backend", "/sample/python", true]],
    );
    assert.equal(
      await page.getByLabel("Вид списка тестов").getAttribute("data-value"),
      "flat",
    );
    await page.evaluate(() => switchTo("/other"));
    assert.equal(await key("root").inputValue(), "");
    assert.equal(await key("find").getAttribute("title"), "Update");
    await page.waitForFunction(() => calls.at(-1)?.root === "/other");
    assert.equal(await key("test-view").getAttribute("data-value"), "tree");
    await page.evaluate(() => switchTo("/project"));
    assert.equal(await key("root").inputValue(), "backend");
    await click("browse-folder");
    assert.match(await key("root-opt:.").textContent(), /Авто/);
    await click("root-opt:.");
    assert.equal(await key("python").inputValue(), "/sample/python");
    await page.reload();
    await click("settings");
    assert.equal(await key("root").inputValue(), "");
    await page.waitForSelector("#list");
    await click("autoDiscover");
    await page.reload();
    await click("settings");
    assert.equal(await key("autoDiscover").isChecked(), false);
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(() => calls.length), 0);
    assert.equal(await page.locator(".test-controls").count(), 0);
    await page.evaluate(() => {
      window.collectionError = true;
    });
    await click("find");
    assert.equal(await page.locator(".test-controls").count(), 0);
    assert.equal(await page.locator("#note").textContent(), "Ошибка сбора · 2");
    assert.equal(await page.locator("#note.failed").count(), 1);
    if (process.env.PREVIEW_EMPTY) {
      await click("settings");
      await page.screenshot({ path: process.env.PREVIEW_EMPTY });
      await click("settings");
    }
    await page.evaluate(() => {
      window.collectionError = false;
    });
    await click("find");
    await page.waitForSelector("#list");
    assert.equal(await page.locator(".test-controls").count(), 1);
    await pick("test-view", "tree");
    await click("expand");
    await click("toggle:" + file);
    await key("filter").fill("test_create");
    assert.equal(await key("pick:" + ids[0]).isVisible(), true);
    await click("collapse");
    await key("filter").fill("");
    assert.equal(
      await key("toggle:" + file).getAttribute("aria-expanded"),
      "false",
    );
    await page.evaluate(() => switchTo("/other"));
    await page.waitForSelector("#list");
    await click("collapse");
    await page.evaluate(() => switchTo("/project"));
    assert.equal(
      await key("toggle:" + file).getAttribute("aria-expanded"),
      "false",
    );
    await click("toggle:" + file);
    assert.equal(await key("pick:" + ids[0]).isVisible(), true);
    await click("toggle:" + group);
    await page.reload();
    await click("find");
    await page.waitForSelector("#list");
    assert.equal(
      await key("toggle:" + file).getAttribute("aria-expanded"),
      "true",
    );
    assert.equal(
      await key("toggle:" + group).getAttribute("aria-expanded"),
      "false",
    );
    await page.evaluate(() => switchTo("/other"));
    await page.waitForSelector("#list");
    assert.equal(await page.locator(".row").count(), 1);
    await click("expand");
    await click("pick:" + group);
    await page.evaluate(() => switchTo("/project"));
    await click("expand");
    assert.equal(await key("clear").isDisabled(), true);
    await click("pick:" + ids[2]);
    await page.reload();
    await click("find");
    assert.equal(await key("pick:" + ids[2]).isChecked(), true);
    assert.equal(await key("pick:" + ids[0]).isChecked(), false);
    await page.evaluate(() => switchTo("/other"));
    await page.waitForSelector("#list");
    assert.equal(await key("pick:" + group).isChecked(), true);
    assert.equal(await key("pick:" + ids[2]).isChecked(), false);
    await page.evaluate(() => {
      window.collectionError = true;
    });
    await click("find");
    await page.evaluate(() => {
      window.collectionError = false;
    });
    await click("find");
    assert.equal(await key("pick:" + group).isChecked(), true);
    await page.evaluate((id) => removeTest(id), ids[0]);
    await click("find");
    await click("selected");
    assert.deepEqual(await page.evaluate(() => calls.at(-1).ids), [ids[1]]);
    await click("clear");
    await page.reload();
    await page.evaluate(() => switchTo("/other"));
    await page.waitForSelector("#list");
    assert.equal(await key("selected").isDisabled(), true);
    const outcome = (id) => branch(id).locator(".outcome");
    await page.evaluate((ids) => {
      window.outcomes = {
        [ids[0]]: "passed",
        [ids[2]]: "skipped",
        [ids[3]]: "passed",
      };
    }, ids);
    await click("all");
    await page.reload();
    await page.evaluate(() => switchTo("/other"));
    await page.waitForSelector("#list");
    await click("expand");
    assert.equal(await outcome(ids[0]).textContent(), "✓");
    assert.match(await outcome(ids[0]).getAttribute("title"), /1.23 s/);
    assert.equal(await outcome(ids[1]).textContent(), "×");
    assert.equal(
      await outcome(ids[2]).getAttribute("class"),
      "outcome skipped",
    );
    assert.equal(await outcome(ids[2]).locator("svg").count(), 1);
    assert.equal(await outcome(group).textContent(), "×");
    await page.evaluate((ids) => {
      window.outcomes = { [ids[1]]: "passed" };
    }, ids);
    await click("retry");
    assert.deepEqual(await page.evaluate(() => calls.at(-1).ids), [ids[1]]);
    assert.equal(await outcome(group).textContent(), "✓");
    assert.equal(
      await outcome(ids[2]).getAttribute("class"),
      "outcome skipped",
    );
    assert.equal(await outcome(ids[2]).locator("svg").count(), 1);
    await page.evaluate((id) => removeTest(id), ids[2]);
    await click("find");
    assert.equal(
      await page.evaluate(
        (id) =>
          Object.values(prefs.lastResults).some((rows) =>
            rows.some((row) => row[0] === id),
          ),
        ids[2],
      ),
      false,
    );
    await page.evaluate(() => {
      window.hold = true;
    });
    await click("all");
    await page.evaluate(
      (ids) => progress({ token: 1, running: [ids[0]], completed: [] }),
      ids,
    );
    assert.equal(
      await outcome(ids[0]).getAttribute("class"),
      "outcome running",
    );
    assert.equal(await outcome(group).getAttribute("class"), "outcome running");
    await click("toggle:" + group);
    await page.evaluate(
      (ids) =>
        progress({
          token: 1,
          running: [ids[1]],
          completed: [[ids[0], "passed", 240, 1700000000000]],
        }),
      ids,
    );
    await click("toggle:" + group);
    assert.equal(await outcome(ids[0]).textContent(), "✓");
    assert.equal(
      await outcome(ids[1]).getAttribute("class"),
      "outcome running",
    );
    assert.equal(await key("clear-results").isDisabled(), true);
    await click("stop");
    assert.equal(await page.locator(".outcome.running").count(), 0);
    assert.equal(await outcome(ids[1]).textContent(), "✓");
    await click("pick:" + ids[0]);
    await click("run:" + ids[0]);
    assert.equal(await key("retry").isDisabled(), false);
    const otherResults = () =>
      page.evaluate(() =>
        Object.entries(prefs.lastResults).filter(
          ([k]) => JSON.parse(k)[0] !== "/other",
        ),
      );
    const before = await otherResults();
    await key("filter").fill("create");
    await click("clear-results");
    await key("filter").fill("");
    assert.equal(await key("retry").isDisabled(), true);
    assert.equal(await key("clear-results").isDisabled(), true);
    assert.equal(await key("pick:" + ids[0]).isChecked(), true);
    assert.equal(await outcome(ids[1]).textContent(), "○");
    assert.deepEqual(await otherResults(), before);
    await page.reload();
    await page.evaluate(() => switchTo("/other"));
    await page.waitForSelector("#list");
    assert.equal(await key("clear-results").isDisabled(), true);
    assert.equal(await key("pick:" + ids[0]).isChecked(), true);
    assert.equal(await outcome(ids[0]).textContent(), "○");
    const callsBeforeNonPy = await page.evaluate(() => calls.length);
    for (const [workspace, title] of [
      ["", "Open a project with tests"], ["offline", "Workspace unavailable"],
      ["ssh", "Unsupported connection"], ["remote-frontend", "No Python project detected"],
    ]) {
      await page.evaluate(w => switchTo(w), workspace);
      await page.getByText(title,{exact:true}).waitFor();
      assert.equal(await key("settings").count(), 0);
      assert.equal(await key("find").count(), 0);
    }
    await page.evaluate(() => switchTo("/frontend"));
    await page.waitForSelector("#inactive");
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(() => calls.length), callsBeforeNonPy);
    assert.equal(
      await page.locator(".inactive-title").textContent(),
      "No Python project detected",
    );
    assert.equal(await key("find").count(), 0);
    assert.equal(await key("settings").count(), 0);
    assert.equal(await page.locator("#settings").count(), 0);
    assert.equal(await page.locator(".test-controls").count(), 0);
    if (process.env.PREVIEW_INACTIVE)
      await page.screenshot({ path: process.env.PREVIEW_INACTIVE });
    await click("enable-project");
    await page.waitForSelector("#list");
    assert.equal(await page.evaluate(() => calls.at(-1).root), "/frontend");
    await click("settings");
    assert.equal(await key("disable-project").isVisible(), true);
    await click("disable-project");
    await page.waitForSelector("#inactive");
    assert.equal(await key("settings").count(), 0);
    assert.equal(await page.locator("#settings").count(), 0);
    assert.equal(
      await page.locator(".inactive-title").textContent(),
      "Disabled for this project",
    );
    await page.reload();
    await page.evaluate(() => switchTo("/frontend"));
    await page.waitForSelector("#inactive");
    await page.waitForTimeout(350);
    assert.equal(
      await page.evaluate(
        () => calls.filter((c) => c.root === "/frontend").length,
      ),
      0,
    );
    await click("enable-project");
    await page.waitForSelector("#list");
    await page.evaluate(() => {
      window.pairedSuite = ["tests/catalog/test_a.py::test_a", "tests/catalog/test_b.py::test_b", "tests/checkout/test_g.py::test_g"];
      switchTo("remote");
    });
    await page.waitForFunction(() => calls.at(-1)?.remote === "paired-1");
    assert.equal(await page.evaluate(() => calls.at(-1).root), "/project");
    assert.equal(await page.locator("#execution-host").count(), 0);
    await click("all");
    assert.equal(await page.locator("pre").count(), 0);
    assert.equal(await page.getByText("traceback").count(), 0);
    if (!(await key("browse-folder").count())) await click("settings");
    await click("browse-folder");
    assert.equal(await key("root-opt:tests/catalog").locator(".folder-count").textContent(), "2");
    assert.equal(await key("root-opt:tests/checkout").locator(".folder-count").textContent(), "1");
    await click("root-opt:tests/catalog");
    await page.waitForFunction(() => calls.at(-1)?.directory === "tests/catalog");
    await click("browse-folder");
    await click("root-opt:/");
    await click("descend:tests");
    await key("root-opt:tests/checkout").waitFor();
    await click("root-opt:..");
    await click("descend:tests");
    await key("root-opt:tests/checkout").waitFor();
    await key("root").fill("tests/checkout");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => calls.at(-1)?.directory === "tests/checkout");
    assert.equal(await page.evaluate(() => calls.at(-1).remote), "paired-1");
    await click("browse-folder");
    assert.match(await key("root-opt:.").textContent(), /Auto.*pytest discovery/);
    await click("root-opt:.");
    await page.waitForFunction(() => calls.at(-1)?.remote === "paired-1" && calls.at(-1)?.directory === ".");
    assert.equal(await key("root").getAttribute("placeholder"), "Auto · pytest discovery");
    await key("python").fill("/missing/python");
    await page.waitForSelector("#python-warning:not([hidden])");
    assert.equal(await page.locator("#python-warning code").textContent(), "/missing/python");
    await click("find");
    await page.waitForSelector("#python-warning:not([hidden])");
    assert.equal(await key("python").inputValue(), "/missing/python");
    await click("python-auto");
    assert.equal(await key("python").inputValue(), "");
    assert.equal(await page.locator("#python-warning").isVisible(), false);
    await page.evaluate(() => switchTo("/elsewhere"));
    await page.waitForFunction(() => calls.at(-1)?.root === "/elsewhere");
    assert.equal(await page.evaluate(() => calls.at(-1).remote), null);
    await page.evaluate(() => switchTo("/empty-suite"));
    await page.getByText("No tests found", {exact:true}).waitFor();
    await page.evaluate(() => switchTo("/no-pytest"));
    await page.getByText("pytest unavailable", {exact:true}).waitFor();
    assert.equal(await key("settings").isVisible(), true);
    assert.deepEqual(errors, []);
    console.log(
      "PASS hover, keyboard, open, run, retry, selection, filter, locale, project switch, width, continuous scroll, project persistence, branch persistence, saved checkboxes, persistent results, clear results",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
