const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Line-ending buffer metadata", () => {
  it("updates after edits, undo and redo without searching the document", async (t) => {
    const main = (await lumine.packages.activatePackage("line-ending")).mainModule;
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    t.mock.method(buffer, "find", () => {
      throw new Error("Unexpected full-document search");
    });
    editor.setText("first\r\nsecond\r\n");
    assert.deepEqual(await main.getLineEndings(editor), new Set(["\r\n"]));
    buffer.setTextInRange(
      [
        [1, 0],
        [1, 0],
      ],
      "third\n",
      { normalizeLineEndings: false },
    );
    assert.deepEqual(await main.getLineEndings(editor), new Set(["\n", "\r\n"]));
    buffer.undo();
    assert.deepEqual(await main.getLineEndings(editor), new Set(["\r\n"]));
    buffer.redo();
    assert.deepEqual(await main.getLineEndings(editor), new Set(["\n", "\r\n"]));
    editor.setText("no ending\r");
    assert.deepEqual(await main.getLineEndings(editor), new Set());
  });
});
