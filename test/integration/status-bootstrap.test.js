const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const windowService = require("../helpers/window-service");

describe("line-ending status bootstrap", () => {
  let main, bar, lease;
  const tiles = () =>
    bar.getRightTiles().filter((tile) => tile.getItem().element?.matches(".line-ending-tile"));

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("status-bar");
    if (lumine.packages.isPackageLoaded("line-ending"))
      await lumine.packages.unloadPackage("line-ending");
    await lumine.workspace.open({
      getTitle: () => "Preview",
      element: document.createElement("div"),
    });
    main = (await lumine.packages.activatePackage("line-ending")).mainModule;
    const StatusBar =
      lumine.packages.getActivePackage("status-bar").mainModule.statusBar.constructor;
    bar = new StatusBar();
    lease = main.consumeStatusBar(windowService(bar));
  });

  afterEach(async () => {
    lease.dispose();
    await lumine.packages.unloadPackage("line-ending");
    bar.destroy();
  });

  it("keeps absent file UI cold and mounts on the first editor before its async read", async () => {
    const filename = path.join(__dirname, "../../lib/status-bar-item.js");
    assert.equal(
      Object.values(require.cache).some((entry) => entry?.filename === filename),
      false,
    );
    assert.deepEqual(tiles(), []);
    const editor = await lumine.workspace.open();
    editor.setText("first\nsecond\n");
    assert.equal(tiles().length, 1);
    assert.equal(
      Object.values(require.cache).some((entry) => entry?.filename === filename),
      true,
    );
    await conditionPromise(() => tiles()[0].getItem().element.textContent === "LF");
  });

  it("does not mount from an editor event after its waiting lease is revoked", async () => {
    lease.dispose();
    await lumine.workspace.open();
    assert.equal(tiles().length, 0);
  });
});
