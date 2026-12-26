const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Line Ending visible picker editor ownership", () => {
  let editor, panel, model;
  beforeEach(async (t) => {
    for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"])
      t.mock.method(lumine.shell, method, async () => {});
    t.mock.method(lumine.application, "openWindow", async () => {});
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("line-ending");
    editor = await lumine.workspace.open();
    editor.setText("first\nsecond\n");
    await lumine.commands.dispatch(lumine.workspace.getElement(), "line-ending:show");
    await conditionPromise(() => lumine.workspace.getModalPanels().some((p) => p.isVisible()));
    panel = lumine.workspace.getModalPanels().find((p) => p.isVisible());
    model = panel.getItem();
  });
  afterEach(async () => {
    if (lumine.packages.isPackageLoaded("line-ending"))
      await lumine.packages.unloadPackage("line-ending");
    editor?.destroy();
    await lumine.fileWatchClient.settlePendingTeardown();
  });
  it("dismisses a visible picker when the editor it owns is closed", () => {
    editor.destroy();
    assert.equal(editor.isDestroyed(), true);
    assert.equal(panel.isVisible(), false);
  });
  it("still converts the captured living editor after another editor becomes active", async () => {
    const other = await lumine.workspace.open();
    try {
      other.setText("other\n");
      await model.selectIndex(1);
      await model.confirmSelection();
      assert.equal(editor.getText(), "first\r\nsecond\r\n");
      assert.equal(other.getText(), "other\n");
      assert.equal(panel.isVisible(), false);
    } finally {
      other.destroy();
    }
  });

  it("converts repeatedly without losing the opening file or its active marker", async () => {
    await model.runAction("select-list:toggle-keep-open");
    const other = await lumine.workspace.open();
    try {
      other.setText("other\n");
      for (const [name, ending] of [
        ["CRLF", "\r\n"],
        ["LF", "\n"],
      ]) {
        await model.selectItemById(name);
        await model.confirmSelection();
        assert.equal(editor.getText(), `first${ending}second${ending}`);
        assert.equal(other.getText(), "other\n");
        assert.equal(panel.isVisible(), true);
        assert.equal(model.getElement().querySelector("li.active").dataset.lineEnding, name);
      }
      editor.destroy();
      assert.equal(panel.isVisible(), false);
    } finally {
      other.destroy();
    }
  });
});
