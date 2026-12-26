const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Line-ending status value", () => {
  it("preserves the DOM and emits only when the value changes", (t) => {
    const StatusBarItem = require("../../lib/status-bar-item");
    const item = new StatusBarItem();
    const changed = t.mock.fn();
    item.onDidChange(changed);
    try {
      const endings = new Set(["\r\n"]);
      item.setLineEndings(endings);
      const label = item.element.firstChild;
      for (let i = 0; i < 1000; i++) item.setLineEndings(new Set(["\r\n"]));
      assert.equal(changed.mock.callCount(), 1);
      assert.equal(item.element.firstChild, label);
      endings.add("\n");
      item.setLineEndings(endings);
      assert.equal(changed.mock.callCount(), 2);
      assert.equal(item.element.textContent, "Mixed");
      item.setLineEndings(new Set(["\n", "\r\n"]));
      assert.equal(changed.mock.callCount(), 2);
      item.setLineEndings(new Set());
      assert.equal(item.element.style.display, "none");
      assert.equal(changed.mock.callCount(), 3);
    } finally {
      item.destroy();
    }
  });
});
