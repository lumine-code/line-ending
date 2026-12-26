const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
describe("line-ending pending picker ownership", () => {
  let Selector, editor, selector;

  beforeEach(async () => {
    await lumine.packages.activatePackage("line-ending");
    ({ Selector } = require("../../lib/selector"));
    editor = await lumine.workspace.open();
    selector = new Selector([
      { name: "LF", value: "\n" },
      { name: "CRLF", value: "\r\n" },
    ]);
  });

  afterEach(() => selector.dispose());

  it("retires a pending picker when the file is renamed and restored", async (t) => {
    const endings = Promise.withResolvers();
    const show = t.mock.method(selector.lineEndingListHost, "show", () => {});
    const pending = selector.show(editor, endings.promise);
    editor.getBuffer().setPath(__filename);
    editor.getBuffer().setPath(null);
    endings.resolve(new Set(["\n"]));
    await pending;
    assert.equal(show.mock.callCount(), 0);
    assert.equal(selector.editor, null);
  });

  it("consumes an obsolete rejected lookup handed to an already disposed selector", async (t) => {
    let consumed = false;
    // A rejection-capable thenable records whether anyone consumes the input
    // without letting the intentionally broken baseline report a global error.
    const lookup = {
      then(_resolve, reject) {
        consumed = true;
        reject(new Error("retired lookup"));
      },
    };
    selector.dispose();
    const version = selector.showVersion;
    const show = t.mock.method(selector.lineEndingListHost, "show");
    await selector.show(editor, lookup);
    await Promise.resolve();

    assert.equal(consumed, true);
    assert.equal(selector.editor, null);
    assert.equal(selector.showVersion, version);
    assert.equal(show.mock.callCount(), 0);
  });

  it("preserves a failed lookup belonging to the live request", async (t) => {
    const error = new Error("current lookup failed");
    const show = t.mock.method(selector.lineEndingListHost, "show");
    const lookup = {
      then(_resolve, reject) {
        reject(error);
      },
    };
    const result = await selector.show(editor, lookup).then(
      () => null,
      (failure) => failure,
    );

    assert.equal(result, error);
    assert.equal(show.mock.callCount(), 0);
  });

  it("settles a pending model update after disposal without calling its destroyed host", async (t) => {
    const update = Promise.withResolvers();
    t.mock.method(selector.lineEndingList, "update", () => update.promise);
    const show = t.mock.method(selector.lineEndingListHost, "show");
    const result = selector.show(editor, new Set(["\n"])).then(
      () => null,
      (error) => error,
    );
    await Promise.resolve();
    selector.dispose();
    await selector.lineEndingListHost.destroy();
    update.resolve();

    assert.equal(await result, null);
    assert.equal(show.mock.callCount(), 0);
  });

  it("keeps the newer picker when an older model update finishes last", async (t) => {
    const update = Promise.withResolvers();
    const originalUpdate = selector.lineEndingList.update.bind(selector.lineEndingList);
    const updates = [update.promise, originalUpdate({})];
    t.mock.method(selector.lineEndingList, "update", () => updates.shift());
    const show = t.mock.method(selector.lineEndingListHost, "show");
    const first = selector.show(editor, new Set(["\n", "\r\n"]));
    await conditionPromise(() => selector.lineEndingList.update.mock.callCount() === 1);
    await selector.show(editor, new Set(["\n"]));
    update.resolve();
    await first;

    assert.equal(show.mock.callCount(), 1);
    assert.equal(selector.currentName, "LF");
  });

  it("does not reopen a picker cancelled during its model update", async (t) => {
    const update = Promise.withResolvers();
    t.mock.method(selector.lineEndingList, "update", () => update.promise);
    const show = t.mock.method(selector.lineEndingListHost, "show");
    const pending = selector.show(editor, new Set(["\n"]));
    await Promise.resolve();
    selector.lineEndingListHost.cancel();
    update.resolve();
    await pending;

    assert.equal(show.mock.callCount(), 0);
    assert.equal(selector.editor, null);
  });

  it("ignores a file lookup that finishes after its captured editor is destroyed", async (t) => {
    const endings = Promise.withResolvers();
    const result = selector.show(editor, endings.promise).then(
      () => null,
      (error) => error,
    );
    const show = t.mock.method(selector.lineEndingListHost, "show");
    editor.destroy();
    endings.resolve(new Set(["\n"]));

    assert.equal(await result, null);
    assert.equal(show.mock.callCount(), 0);
  });

  it("keeps the latest command target when an older file lookup finishes last", async (t) => {
    const endings = Promise.withResolvers();
    editor.getLineEndings = () => endings.promise;
    editor.setLineEnding = t.mock.fn();
    const workspace = lumine.views.getView(lumine.workspace);
    const first = lumine.commands.dispatch(workspace, "line-ending:show");
    const newer = await lumine.workspace.open();
    newer.getLineEndings = () => Promise.resolve(new Set(["\r\n"]));
    newer.setLineEnding = t.mock.fn();
    await lumine.commands.dispatch(workspace, "line-ending:show");
    endings.resolve(new Set(["\n"]));
    await first;
    const model = lumine.workspace.getModalPanels()[0].getItem();
    await model.selectIndex(0);
    await model.confirmSelection();

    assert.ok(
      newer.setLineEnding.mock.calls.some((call) => isDeepStrictEqual(call.arguments, ["\n"])),
    );
    assert.equal(editor.setLineEnding.mock.callCount(), 0);
  });

  it("preserves a captured file through an active-tab change while its lookup is pending", async (t) => {
    const endings = Promise.withResolvers();
    editor.getLineEndings = () => endings.promise;
    editor.setLineEnding = t.mock.fn();
    const pending = lumine.commands.dispatch(
      lumine.views.getView(lumine.workspace),
      "line-ending:show",
    );
    const other = await lumine.workspace.open();
    other.setLineEnding = t.mock.fn();
    endings.resolve(new Set(["\n"]));
    await pending;
    const model = lumine.workspace.getModalPanels()[0].getItem();
    await model.selectIndex(1);
    await model.confirmSelection();

    assert.ok(
      editor.setLineEnding.mock.calls.some((call) => isDeepStrictEqual(call.arguments, ["\r\n"])),
    );
    assert.equal(other.setLineEnding.mock.callCount(), 0);
  });

  it("keeps a reopened selector's current marker when an older conversion settles", async () => {
    const conversion = Promise.withResolvers();
    editor.setLineEnding = () => conversion.promise;
    await selector.show(editor, new Set(["\n"]));
    const pending = selector.useLineEnding({ name: "CRLF", value: "\r\n" }, { keepOpen: true });
    selector.lineEndingListHost.cancel();
    await selector.show(editor, new Set(["\n"]));
    conversion.resolve();
    await pending;

    assert.equal(selector.currentName, "LF");
    assert.equal(selector.lineEndingListHost.isVisible(), true);
    assert.equal(selector.editor, editor);
  });

  it("settles a file lookup after package deactivation without publishing a modal", async () => {
    const endings = Promise.withResolvers();
    editor.getLineEndings = () => endings.promise;
    const pending = lumine.commands
      .dispatch(lumine.views.getView(lumine.workspace), "line-ending:show")
      .then(
        () => null,
        (error) => error,
      );
    await lumine.packages.deactivatePackage("line-ending");
    endings.resolve(new Set(["\n"]));

    assert.equal(await pending, null);
    assert.ok(lumine.workspace.getModalPanels().length === 0);
  });
});
