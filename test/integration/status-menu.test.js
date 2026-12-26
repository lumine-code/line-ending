const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("line-ending status action menu", () => {
  let editor;
  const tile = () => lumine.workspace.getElement().querySelector(".line-ending-tile");
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("status-bar");
    await lumine.packages.activatePackage("line-ending");
    editor = await lumine.workspace.open();
    editor.setText("first\nsecond\n");
    await conditionPromise(() => tile() && tile().style.display !== "none");
    editor.getElement().focus();
  });
  afterEach(async () => {
    await lumine.workspace.discardEditorWindows();
    await lumine.packages.deactivatePackage("line-ending");
  });

  it("offers the primary mouse action and ignores right button clicks", (t) => {
    const element = tile();
    assert.equal(element.hasAttribute("data-context-menu-boundary"), true);
    const commands = lumine.contextMenu.templateForElement(element).map((item) => item.command);
    assert.ok(commands.includes("line-ending:show"));
    const [tooltip] = lumine.tooltips.findTooltips(element);
    assert.ok(tooltip.getTitle().includes("Click to"));
    assert.ok(!tooltip.getTitle().includes("tooltip-composite"));
    const dispatch = t.mock.method(lumine.commands, "dispatch", () => {});
    element.dispatchEvent(new MouseEvent("click", { button: 2, bubbles: true }));
    lumine.contextMenu.templateForElement(element);
    assert.equal(dispatch.mock.callCount(), 0);
    element.click();
    assert.deepEqual(
      dispatch.mock.calls.map((call) => call.arguments),
      [[element, "line-ending:show"]],
    );
  });

  it("retires the tile click handler and its menu on deactivation", async (t) => {
    const element = tile();
    await lumine.packages.deactivatePackage("line-ending");
    const dispatch = t.mock.method(lumine.commands, "dispatch", () => {});
    element.click();
    assert.equal(dispatch.mock.callCount(), 0);
    assert.ok(
      !lumine.contextMenu
        .templateForElement(element)
        .map((item) => item.command)
        .includes("line-ending:show"),
    );
  });

  it("converts the file directly from the tile without requiring editor focus", async () => {
    editor.setText("first\r\nsecond\r\n");
    const commands = lumine.contextMenu.templateForElement(tile()).map((item) => item.command);
    assert.ok(commands.includes("line-ending:convert-to-lf"));
    assert.ok(commands.includes("line-ending:convert-to-crlf"));
    await lumine.commands.dispatch(tile(), "line-ending:convert-to-lf");
    assert.equal(editor.getText(), "first\nsecond\n");
    await lumine.commands.dispatch(tile(), "line-ending:convert-to-crlf");
    assert.equal(editor.getText(), "first\r\nsecond\r\n");
  });

  it("converts a window's backing file while leaving its embedded editor alone", async (t) => {
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    const cell = lumine.workspace.buildTextEditor();
    cell.setText("Cell\nsource\n");
    const file = lumine.workspace.buildTextEditor();
    file.getLineEndings = () => new Set(["\n"]);
    file.setLineEnding = t.mock.fn();
    const host = extra.getDocument().createElement("div");
    host.canCopy = () => false;
    host.getFileTextEditor = () => file;
    host.getActiveEmbeddedTextEditor = () => cell;
    host.onDidChangeActiveTextEditors = () => ({ dispose() {} });
    host.append(lumine.views.getView(cell));
    extra.getEditorContainer().getActivePane().activateItem(host, { activatePane: true });
    const remoteTile = extra.getElement().querySelector(".line-ending-tile");
    const keys = lumine.keymaps.add("line-ending-file-scope-spec", {
      'lumine-text-editor[data-menu-owner="file"]': { "ctrl-alt-1": "line-ending:convert-to-crlf" },
      'lumine-text-editor[data-menu-owner="cell"]': { "ctrl-alt-2": "line-ending:convert-to-crlf" },
    });
    file.getElement().setAttribute("data-menu-owner", "file");
    cell.getElement().setAttribute("data-menu-owner", "cell");
    try {
      cell.getElement().focus();
      const menu = lumine.contextMenu.templateForElement(remoteTile);
      const conversion = menu.find((item) => item.command === "line-ending:convert-to-crlf");
      assert.equal(
        conversion.keyBindingLabel,
        process.platform === "darwin" ? "⌃⌥2" : "Ctrl+Alt+2",
      );
      const popup = lumine.contextMenu.show(remoteTile, menu);
      try {
        assert.equal(
          popup.rootList.items.find((item) => item.template.command === conversion.command)
            .keystrokeElement.textContent,
          conversion.keyBindingLabel,
        );
      } finally {
        popup.close();
      }
      await lumine.commands.dispatch(remoteTile, "line-ending:convert-to-crlf");
      assert.deepEqual(
        file.setLineEnding.mock.calls.map((call) => call.arguments),
        [["\r\n"]],
      );
      assert.equal(cell.getText(), "Cell\nsource\n");
      assert.equal(editor.getText(), "first\nsecond\n");
    } finally {
      keys.dispose();
      await extra.getEditorContainer().getActivePane().destroyItem(host, true);
      cell.destroy();
      file.destroy();
    }
  });
  it("shows a matching workspace shortcut independently of whether a file editor exists", async () => {
    const element = tile();
    const keys = lumine.keymaps.add("line-ending-empty-scope-spec", {
      "lumine-workspace": { "ctrl-alt-1": "line-ending:show" },
    });
    try {
      const preview = document.createElement("div");
      preview.tabIndex = -1;
      await lumine.workspace.open({
        getTitle: () => "Preview",
        element: preview,
      });
      preview.focus();
      assert.equal(
        lumine.contextMenu.templateForElement(element)[0].keyBindingLabel,
        process.platform === "darwin" ? "⌃⌥1" : "Ctrl+Alt+1",
      );
    } finally {
      keys.dispose();
    }
  });
});
