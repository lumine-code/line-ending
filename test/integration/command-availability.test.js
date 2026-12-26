const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Line ending command availability", () => {
  let main, editor;
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("line-ending")).mainModule;
    editor = await lumine.workspace.open();
    editor.setText("one\ntwo\n");
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("line-ending");
    editor.destroy();
  });
  it("declines readonly conversion through both registry and the direct helper", async () => {
    editor.setReadOnly(true);
    for (const name of [
      "line-ending:show",
      "line-ending:convert-to-lf",
      "line-ending:convert-to-crlf",
    ])
      assert.equal(lumine.commands.canDispatch(editor.element, name), false);
    await lumine.commands.dispatch(editor.element, "line-ending:convert-to-crlf");
    assert.equal(main.setLineEnding(editor, "\r\n"), false);
    assert.equal(editor.getText(), "one\ntwo\n");
  });
  it("guards a captured picker editor that becomes readonly", async () => {
    const { Selector } = require("../../lib/selector");
    const selector = new Selector([{ name: "CRLF", value: "\r\n" }]);
    await selector.show(editor, new Set(["\n"]));
    editor.setReadOnly(true);
    const list = selector.lineEndingList;
    assert.equal(
      lumine.commands.canDispatch(
        list.getElement(),
        "line-ending:use-selected-line-ending",
        list.getActionContext(),
      ),
      false,
    );
    assert.equal(selector.useLineEnding({ name: "CRLF", value: "\r\n" }), false);
    assert.equal(editor.getText(), "one\ntwo\n");
    selector.dispose();
  });
  it("keeps empty workspaces unavailable without reading or scanning a buffer", () => {
    editor.destroy();
    assert.equal(
      lumine.commands.canDispatch(lumine.workspace.getElement(), "line-ending:show"),
      false,
    );
    assert.equal(main.canChangeLineEnding(null), false);
  });
});
