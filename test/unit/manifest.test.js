const { test } = require("node:test");
const assert = require("node:assert/strict");

test("declares the supported editor version", () => {
  assert.deepEqual(require("../../package.json").engines, { lumine: "^1.0.0" });
});
