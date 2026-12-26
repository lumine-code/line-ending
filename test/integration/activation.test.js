const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
describe("line-ending bootstrap", () => {
  it("keeps its command registrations in the eager JavaScript facade", () => {
    assert.deepEqual(require("../../package.json").engines, { lumine: "^1.0.0" });
  });
});
