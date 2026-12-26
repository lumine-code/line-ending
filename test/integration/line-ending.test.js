const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const windowService = require("../helpers/window-service");
const { Emitter, TextEditor } = require("lumine");
const path = require("path");
const { createRequire } = require("node:module");

describe("line ending selector", () => {
  let helpers, lineEndingTile, Selector;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());

    await lumine.packages.activatePackage("status-bar");

    const pack = await lumine.packages.activatePackage("line-ending");
    const currentRequire = createRequire(path.join(pack.path, "package.json"));
    helpers = currentRequire("./lib/helpers");
    ({ Selector } = currentRequire("./lib/selector"));

    await timeoutPromise(1);

    const statusBar = lumine.workspace.getFooterPanels()[0].getItem();
    assert.deepEqual(statusBar.getRightTiles(), []);
    // Exercise the real first-use boundary before testing the tile's updates.
    const firstEditor = await lumine.workspace.open();
    lineEndingTile = statusBar.getRightTiles()[0].getItem();
    lumine.workspace.paneForItem(firstEditor).removeItem(firstEditor);
    firstEditor.destroy();
    assert.match(lineEndingTile.element.className, /line-ending-tile/);
    assert.equal(lineEndingTile.element.textContent, "");
  });

  it("destroys its tile when the status-bar service edge disappears", async (t) => {
    await lumine.workspace.open();
    const tile = { destroy: t.mock.fn() };
    const mainModule = lumine.packages.getActivePackage("line-ending").mainModule;
    const registration = mainModule.consumeStatusBar(
      windowService({
        addRightTile() {
          return tile;
        },
      }),
    );

    registration.dispose();
    assert.ok(tile.destroy.mock.callCount() > 0);
  });

  it("updates the tile from metadata without reading atomic change strings", async (t) => {
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    editor.setText("first\nsecond");
    await conditionPromise(() => lineEndingTile.element.textContent === "LF");
    const change = {};
    for (const key of ["oldText", "newText"])
      Object.defineProperty(change, key, {
        get() {
          throw new Error("Document-sized string read");
        },
      });
    t.mock.method(buffer, "getLineEndings", () => new Set(["\r\n"]));
    assert.doesNotThrow(() => buffer.emitter.emit("did-change-text", change));
    await conditionPromise(() => lineEndingTile.element.textContent === "CRLF");
  });

  it("converts large snapshots atomically and preserves undo without a whole-text read", async (t) => {
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    const text = "abc\r\ndef\nghi\rjkl\n".repeat(70000);
    buffer.setText(text);
    const original = buffer.getTextSnapshot();
    t.mock.method(buffer, "getText", () => {
      throw new Error("Whole-document read");
    });
    const main = lumine.packages.getActivePackage("line-ending").mainModule;
    await main.setLineEnding(editor, "\r\n");
    assert.deepEqual(buffer.getLineEndings(), new Set(["\r\n"]));
    assert.equal(buffer.getTextSnapshot().slice(0, 20), "abc\r\ndef\r\nghi\rjkl\r\na");
    editor.undo();
    assert.equal(buffer.getTextSnapshot().equals(original), true);
  });

  it("drops a pending large conversion after a path round trip", async (t) => {
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    editor.setText("x".repeat(1024 * 1024 + 1) + "\r\n");
    const before = buffer.getTextSnapshot();
    const preferred = buffer.getPreferredLineEnding();
    const error = t.mock.method(lumine.notifications, "addError", () => {});
    const main = lumine.packages.getActivePackage("line-ending").mainModule;
    const result = main.setLineEnding(editor, "\n");
    buffer.setPath(__filename);
    buffer.setPath(null);
    assert.equal(await result, false);
    assert.equal(buffer.getTextSnapshot().equals(before), true);
    assert.equal(buffer.getPreferredLineEnding(), preferred);
    assert.equal(error.mock.callCount(), 0);
  });

  it("converts a large document with custom range tracking and retains cursor and undo", async (t) => {
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    const prefix = "x".repeat(1024 * 1024 + 1) + "\n";
    buffer.setText(prefix + "abc\r\ndef\nghi\rjkl\n");
    editor.setCursorBufferPosition([2, 2]);
    buffer.clearUndoStack();
    const original = buffer.getTextSnapshot();
    const tracked = [];
    const layer = buffer.addMarkerLayer({
      destroyInvalidatedMarkers: true,
      trackRanges(entries) {
        tracked.push(buffer.getTextSnapshot().slice(prefix.length));
        return entries.map(({ id }) => ({ id, range: null }));
      },
    });
    layer.markRange(
      [
        [2, 0],
        [3, 0],
      ],
      { invalidate: "never" },
    );
    t.mock.method(buffer, "getText", () => {
      throw new Error("Whole-document read");
    });
    const main = lumine.packages.getActivePackage("line-ending").mainModule;
    await main.setLineEnding(editor, "\r\n");
    assert.deepEqual(buffer.getLineEndings(), new Set(["\r\n"]));
    assert.equal(buffer.getTextSnapshot().slice(prefix.length + 1), "abc\r\ndef\r\nghi\rjkl\r\n");
    assert.deepEqual(tracked, ["\nabc\r\ndef\r\nghi\rjkl\n"]);
    assert.deepEqual(editor.getCursorBufferPosition().serialize(), [2, 2]);
    editor.undo();
    assert.equal(buffer.getTextSnapshot().equals(original), true);
  });

  it("keeps an already uniform document unchanged when selecting its ending", async (t) => {
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    editor.setText("line\n".repeat(220000));
    const original = buffer.getTextSnapshot();
    t.mock.method(buffer, "replaceAllMatches", () => {
      throw new Error("Unnecessary document scan");
    });
    t.mock.method(buffer, "getText", () => {
      throw new Error("Whole-document read");
    });
    await lumine.packages.getActivePackage("line-ending").mainModule.setLineEnding(editor, "\n");
    assert.equal(buffer.getPreferredLineEnding(), "\n");
    assert.equal(buffer.getTextSnapshot().equals(original), true);
  });

  it("records the chosen ending when an atomic edit commits before a listener fails", async (t) => {
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    const text = "x".repeat(1024 * 1024) + "\r\n\nline\r\n";
    buffer.setText(text);
    buffer.setPreferredLineEnding("\r\n");
    let observedEnding;
    const failure = new Error("Listener failed");
    const listener = buffer.onDidChange(() => {
      observedEnding = buffer.getPreferredLineEnding();
      throw failure;
    });
    t.mock.method(buffer, "getText", () => {
      throw new Error("Whole-document read");
    });
    t.mock.method(lumine.notifications, "addError", () => {});
    try {
      await assert.rejects(
        lumine.packages.getActivePackage("line-ending").mainModule.setLineEnding(editor, "\n"),
        { committed: true, replacementCount: 2 },
      );
    } finally {
      listener.dispose();
    }
    assert.equal(observedEnding, "\n");
    assert.deepEqual(buffer.getLineEndings(), new Set(["\n"]));
    assert.ok(
      lumine.notifications.addError.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [
          "Line endings changed, but a change listener failed",
          {
            detail: "All 2 replacements were committed, but an observer failed",
            dismissable: true,
          },
        ]),
      ),
    );
  });

  it("keeps the previous preference if a small conversion fails before the edit", async () => {
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    buffer.setText("line\r\n");
    buffer.setPreferredLineEnding("\r\n");
    const listener = buffer.onWillChange(() => {
      throw new Error("Edit blocked");
    });
    const main = lumine.packages.getActivePackage("line-ending").mainModule;
    try {
      assert.throws(
        () => main.setLineEnding(editor, "\n"),
        (error) => error instanceof Error && error.message === "Edit blocked",
      );
    } finally {
      listener.dispose();
    }
    assert.equal(buffer.getText(), "line\r\n");
    assert.equal(buffer.getPreferredLineEnding(), "\r\n");
  });

  it("sets the preference when a small conversion commits before a listener fails", async () => {
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    buffer.setText("line\r\n");
    buffer.setPreferredLineEnding("\r\n");
    const failure = new Error("Listener failed");
    const listener = buffer.onDidChange(() => {
      throw failure;
    });
    const main = lumine.packages.getActivePackage("line-ending").mainModule;
    try {
      assert.throws(
        () => main.setLineEnding(editor, "\n"),
        (caught) => isDeepStrictEqual(caught, failure),
      );
    } finally {
      listener.dispose();
    }
    assert.equal(buffer.getText(), "line\n");
    assert.equal(buffer.getPreferredLineEnding(), "\n");
    buffer.undo();
    assert.equal(buffer.getText(), "line\r\n");
  });

  it("keeps the previous preference when an enclosing transaction rolls back", async () => {
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    buffer.setText("line\r\n");
    buffer.setPreferredLineEnding("\r\n");
    const main = lumine.packages.getActivePackage("line-ending").mainModule;

    assert.throws(
      () =>
        buffer.transact(() => {
          main.setLineEnding(editor, "\n");
          assert.equal(buffer.getText(), "line\n");
          throw new Error("Transaction aborted");
        }),
      (error) => error instanceof Error && error.message === "Transaction aborted",
    );

    assert.equal(buffer.getText(), "line\r\n");
    assert.equal(buffer.getPreferredLineEnding(), "\r\n");
  });

  it("keeps the previous preference if an edit invalidates a prepared conversion", async (t) => {
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    const text = "x".repeat(1024 * 1024) + "\nline\r\n";
    buffer.setText(text);
    buffer.setPreferredLineEnding("\n");
    t.mock.method(lumine.notifications, "addError", () => {});
    const main = lumine.packages.getActivePackage("line-ending").mainModule;
    const conversion = main.setLineEnding(editor, "\r\n");
    buffer.append("new text");
    await assert.rejects(conversion);
    assert.equal(buffer.getPreferredLineEnding(), "\n");
    assert.equal(buffer.getTextSnapshot().slice(-15), "\nline\r\nnew text");
  });

  describe("Commands", () => {
    let editor, editorElement;

    beforeEach(async () => {
      const e = await lumine.workspace.open(
        path.join(__dirname, "../fixtures", "mixed-endings.md"),
      );
      editor = e;
      editorElement = lumine.views.getView(editor);
      globalThis.attachToDOM(editorElement);
    });

    it("does not register conversion commands on mini editors", () => {
      const miniEditor = lumine.workspace.buildTextEditor({ mini: true });
      const miniElement = lumine.views.getView(miniEditor);

      try {
        const commands = lumine.commands
          .findCommands({ target: miniElement })
          .map((command) => command.name);
        assert.ok(!commands.includes("line-ending:convert-to-lf"));
        assert.ok(!commands.includes("line-ending:convert-to-crlf"));
      } finally {
        miniEditor.destroy();
      }
    });

    describe('When "line-ending:convert-to-lf" is run', () => {
      it("converts the file to LF line endings", () => {
        editorElement.focus();
        lumine.commands.dispatch(document.activeElement, "line-ending:convert-to-lf");
        assert.equal(editor.getText(), "Hello\nGoodbye\nMixed\n");
      });
    });

    describe('When "line-ending:convert-to-crlf" is run', () => {
      it("converts the file to CRLF line endings", () => {
        editorElement.focus();
        lumine.commands.dispatch(document.activeElement, "line-ending:convert-to-crlf");
        assert.equal(editor.getText(), "Hello\r\nGoodbye\r\nMixed\r\n");
      });
    });

    it("converts the active file editor when dispatched from an embedded editor", (t) => {
      const cellText = editor.getText();
      const fileEditor = lumine.workspace.buildTextEditor();
      fileEditor.setLineEnding = t.mock.fn();
      const pane = lumine.workspace.paneForItem(editor);
      const root = document.createElement("div");
      const richItem = {
        canCopy: () => false,
        element: root,
        getFileTextEditor: () => fileEditor,
        getActiveTextEditor: () => editor,
      };
      pane.removeItem(editor);
      root.append(editorElement);
      pane.activateItem(richItem);

      lumine.commands.dispatch(editorElement, "line-ending:convert-to-crlf");

      assert.ok(
        fileEditor.setLineEnding.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, ["\r\n"]),
        ),
      );
      assert.equal(editor.getText(), cellText);
      pane.removeItem(richItem);
      pane.activateItem(editor);
      fileEditor.destroy();
    });

    it("converts a rich view's file when its dormant editor is targeted in command mode", async (t) => {
      const pane = lumine.workspace.getCenter().getActivePane();
      const fileEditor = lumine.workspace.buildTextEditor();
      const cellEditor = lumine.workspace.buildTextEditor();
      const cellElement = lumine.views.getView(cellEditor);
      const host = document.createElement("div");
      const cellText = "Cell\r\nsource\r\n";
      cellEditor.setText(cellText);
      fileEditor.setLineEnding = t.mock.fn();
      host.getTitle = () => "Rich file";
      host.canCopy = () => false;
      host.getFileTextEditor = () => fileEditor;
      host.getActiveEmbeddedTextEditor = () => null;
      host.onDidChangeActiveTextEditors = () => ({ dispose() {} });
      host.appendChild(cellElement);
      pane.activateItem(host);

      try {
        assert.equal(lumine.workspace.getActiveEmbeddedTextEditor(), undefined);

        lumine.commands.dispatch(cellElement, "line-ending:convert-to-lf");

        assert.ok(
          fileEditor.setLineEnding.mock.calls.some((call) =>
            isDeepStrictEqual(call.arguments, ["\n"]),
          ),
        );
        assert.equal(cellEditor.getText(), cellText);
      } finally {
        await pane.destroyItem(host, true);
        cellEditor.destroy();
        fileEditor.destroy();
      }
    });

    it("retains the dispatch target when it is not the active embedded editor", (t) => {
      const activeEditor = lumine.workspace.buildTextEditor();
      activeEditor.setText("Active\n");
      t.mock.method(lumine.workspace, "getActiveEmbeddedTextEditor", () => activeEditor);
      t.mock.method(lumine.workspace, "getActiveFileTextEditor", () => activeEditor);

      lumine.commands.dispatch(editorElement, "line-ending:convert-to-lf");

      assert.equal(editor.getText(), "Hello\nGoodbye\nMixed\n");
      assert.equal(activeEditor.getText(), "Active\n");
      activeEditor.destroy();
    });

    describe('When "line-ending:show" is run', () => {
      async function showSelector() {
        await lumine.commands.dispatch(lumine.views.getView(lumine.workspace), "line-ending:show");
        await conditionPromise(() =>
          lumine.workspace.getModalPanels().some((panel) => panel.isVisible()),
        );
        const view = lumine.workspace
          .getModalPanels()
          .find((panel) => panel.isVisible())
          .getItem();
        await conditionPromise(() => view.getElement().querySelector("li"));
        return view;
      }

      function rowNames(view) {
        return Array.from(view.getElement().querySelectorAll("li"), (li) => li.dataset.lineEnding);
      }

      it("offers Mixed, ticked and last, when the file uses both", async () => {
        const view = await showSelector();

        assert.deepEqual(rowNames(view), ["LF", "CRLF", "Mixed"]);
        assert.equal(view.getElement().querySelector("li.active").dataset.lineEnding, "Mixed");
      });

      it("refuses to apply Mixed and says why, without closing", async () => {
        const view = await showSelector();
        const before = editor.getText();

        await view.selectIndex(rowNames(view).indexOf("Mixed"));
        await view.confirmSelection();

        assert.equal(editor.getText(), before);
        assert.equal(lumine.workspace.getModalPanels()[0].isVisible(), true);
        assert.ok(view.getStatus().message.includes("Pick LF or CRLF"));
      });

      it("offers only the two real endings when the file agrees with itself, ticking the one it uses", async () => {
        await lumine.workspace.open(path.join(__dirname, "../fixtures", "unix-endings.md"));
        const view = await showSelector();

        assert.deepEqual(rowNames(view), ["LF", "CRLF"]);
        assert.equal(view.getElement().querySelector("li.active").dataset.lineEnding, "LF");
      });

      it("applies a real ending and closes", async () => {
        const view = await showSelector();

        await view.selectIndex(rowNames(view).indexOf("CRLF"));
        await view.confirmSelection();

        assert.equal(editor.getText(), "Hello\r\nGoodbye\r\nMixed\r\n");
        assert.equal(lumine.workspace.getModalPanels()[0].isVisible(), false);
      });

      it("applies an asynchronous file protocol to the editor captured on open", async (t) => {
        const fileEditor = lumine.workspace.buildTextEditor();
        fileEditor.getLineEndings = () => Promise.resolve(new Set(["\n"]));
        fileEditor.setLineEnding = t.mock.fn();
        await lumine.workspace.open(fileEditor, { pending: false });
        assert.equal(lumine.workspace.getActiveFileTextEditor(), fileEditor);

        const view = await showSelector();
        const otherEditor = await lumine.workspace.open("", { pending: false });
        assert.equal(fileEditor.isDestroyed(), false);
        otherEditor.setLineEnding = t.mock.fn();
        await view.selectIndex(rowNames(view).indexOf("CRLF"));
        await view.confirmSelection();

        assert.ok(
          fileEditor.setLineEnding.mock.calls.some((call) =>
            isDeepStrictEqual(call.arguments, ["\r\n"]),
          ),
        );
        assert.equal(otherEditor.setLineEnding.mock.callCount(), 0);
      });

      it("forgets its captured editor when cancelled", async () => {
        const selector = new Selector([
          { name: "LF", value: "\n" },
          { name: "CRLF", value: "\r\n" },
        ]);

        try {
          await selector.show(editor, new Set(["\n"]));
          assert.equal(selector.editor, editor);

          selector.lineEndingListHost.cancel();

          assert.equal(selector.editor, null);
        } finally {
          selector.dispose();
        }
      });
    });
  });

  describe("Status bar tile", () => {
    async function afterTileChange(action) {
      const changed = Promise.withResolvers();
      const subscription = lineEndingTile.onDidChange(changed.resolve);
      try {
        const result = await action();
        await changed.promise;
        return result;
      } finally {
        subscription.dispose();
      }
    }

    function openFixture(name) {
      return afterTileChange(() =>
        lumine.workspace.open(path.join(__dirname, "../fixtures", name)),
      );
    }

    for (const [platform, configured, ending, preferred] of [
      ["win32", null, "CRLF", "\r\n"],
      ["darwin", null, "LF", "\n"],
      ["win32", "LF", "LF", "\n"],
      ["darwin", "CRLF", "CRLF", "\r\n"],
    ]) {
      it(
        "uses " +
          ending +
          " for an empty file on " +
          platform +
          (configured ? " with an explicit default" : ""),
        async (t) => {
          t.mock.method(helpers, "getProcessPlatform", () => platform);
          if (configured) lumine.config.set("line-ending.defaultLineEnding", configured);
          const editor = await afterTileChange(() => lumine.workspace.open(""));
          assert.equal(lineEndingTile.element.textContent, ending);
          assert.equal(editor.getBuffer().getPreferredLineEnding(), preferred);
          assert.equal(
            getTooltipText(lineEndingTile.element),
            ending === "LF"
              ? "File uses LF (Unix) line endings. Click to select line endings."
              : "File uses CRLF (Windows) line endings. Click to select line endings.",
          );
        },
      );
    }

    for (const [name, expected] of [
      ["windows-endings.md", "CRLF"],
      ["unix-endings.md", "LF"],
      ["mixed-endings.md", "Mixed"],
    ]) {
      it("displays " + expected + " for " + name, async () => {
        const editor = await openFixture(name);
        assert.equal(lineEndingTile.element.textContent, expected);
        if (expected === "LF") assert.equal(editor.getBuffer().getPreferredLineEnding(), null);
      });
    }

    describe("clicking the tile", () => {
      let lineEndingModal, lineEndingSelector;

      // The picker reads the buffer's line endings before it opens — that is
      // what decides the tick and whether there is a "Mixed" row — so the
      // panel arrives a turn after the click rather than during it.
      async function clickTile() {
        lineEndingTile.element.dispatchEvent(new MouseEvent("click", {}));
        await conditionPromise(() => lumine.workspace.getModalPanels().length > 0);
        lineEndingModal = lumine.workspace.getModalPanels()[0];
        lineEndingSelector = lineEndingModal.getItem();
        await conditionPromise(() => lineEndingSelector.getElement().querySelector("li"));
      }

      beforeEach(async () => {
        globalThis.attachToDOM(lumine.views.getView(lumine.workspace));

        await openFixture("unix-endings.md");
      });

      describe("when the text editor has focus", () => {
        it("opens the line ending selector modal for the text editor", async () => {
          lumine.workspace.getCenter().activate();
          const item = lumine.workspace.getActivePaneItem();
          assert.equal(item.getFileName && item.getFileName(), "unix-endings.md");

          await clickTile();

          assert.equal(lineEndingModal.isVisible(), true);
          assert.equal(lineEndingSelector.getElement().contains(document.activeElement), true);
          let listItems = lineEndingSelector.getElement().querySelectorAll("li");
          assert.equal(listItems[0].textContent, "LF");
          assert.equal(listItems[1].textContent, "CRLF");
        });
      });

      describe("when the text editor does not have focus", () => {
        it("opens the line ending selector modal for the active text editor", async () => {
          lumine.workspace.getLeftDock().activate();
          const item = lumine.workspace.getActivePaneItem();
          assert.equal(item instanceof TextEditor, false);

          await clickTile();

          assert.equal(lineEndingModal.isVisible(), true);
          assert.equal(lineEndingSelector.getElement().contains(document.activeElement), true);
          let listItems = lineEndingSelector.getElement().querySelectorAll("li");
          assert.equal(listItems[0].textContent, "LF");
          assert.equal(listItems[1].textContent, "CRLF");
        });
      });

      describe("when selecting a different line ending for the file", () => {
        it("changes the line endings in the buffer", async () => {
          await clickTile();

          lineEndingSelector.getQueryEditor().setText("CR");
          await afterTileChange(() => lineEndingSelector.confirmSelection());
          assert.equal(lineEndingModal.isVisible(), false);
          assert.equal(lineEndingTile.element.textContent, "CRLF");
          const editor = lumine.workspace.getActiveTextEditor();
          assert.equal(editor.getText(), "Hello\r\nGoodbye\r\nUnix\r\n");
          assert.equal(editor.getBuffer().getPreferredLineEnding(), "\r\n");
        });
      });

      describe("when modal is exited", () => {
        it("leaves the tile selection as-is", async () => {
          await clickTile();

          lineEndingModal.hide();
          assert.equal(lineEndingTile.element.textContent, "LF");
        });
      });
    });

    describe("closing the last text editor", () => {
      it("displays no line ending in the status bar", async () => {
        await lumine.workspace.open(path.join(__dirname, "../fixtures", "unix-endings.md"));
        lumine.workspace.getActivePane().destroy();
        assert.equal(lineEndingTile.element.textContent, "");
      });
    });

    describe("when the buffer's line endings change", () => {
      let editor;

      beforeEach(async () => {
        editor = await openFixture("unix-endings.md");
      });

      it("updates the line ending text in the tile", async () => {
        let tileText = lineEndingTile.element.textContent;
        let tileUpdateCount = 0;
        Object.defineProperty(lineEndingTile.element, "textContent", {
          get() {
            return tileText;
          },

          set(text) {
            tileUpdateCount++;
            tileText = text;
          },
        });

        assert.equal(lineEndingTile.element.textContent, "LF");
        assert.equal(
          getTooltipText(lineEndingTile.element),
          "File uses LF (Unix) line endings. Click to select line endings.",
        );

        await afterTileChange(() => {
          editor.setTextInBufferRange(
            [
              [0, 0],
              [0, 0],
            ],
            "... ",
          );
          editor.setTextInBufferRange(
            [
              [0, Infinity],
              [1, 0],
            ],
            "\r\n",
            {
              normalizeLineEndings: false,
            },
          );
        });

        assert.equal(tileUpdateCount, 1);
        assert.equal(lineEndingTile.element.textContent, "Mixed");
        assert.equal(
          getTooltipText(lineEndingTile.element),
          "File uses mixed line endings. Click to select line endings.",
        );

        await afterTileChange(() => {
          lumine.commands.dispatch(editor.getElement(), "line-ending:convert-to-crlf");
        });

        assert.equal(tileUpdateCount, 2);
        assert.equal(lineEndingTile.element.textContent, "CRLF");
        assert.equal(
          getTooltipText(lineEndingTile.element),
          "File uses CRLF (Windows) line endings. Click to select line endings.",
        );

        await afterTileChange(() => {
          lumine.commands.dispatch(editor.getElement(), "line-ending:convert-to-lf");
        });

        assert.equal(tileUpdateCount, 3);
        assert.equal(lineEndingTile.element.textContent, "LF");

        editor.setTextInBufferRange(
          [
            [0, 0],
            [0, 0],
          ],
          "\n",
        );

        await timeoutPromise(100);

        assert.equal(tileUpdateCount, 3);
      });

      it("rescans when the removed text starts with a line ending", async () => {
        const mixedEditor = await lumine.workspace.open(
          path.join(__dirname, "../fixtures", "mixed-endings.md"),
        );
        await conditionPromise(() => lineEndingTile.element.textContent === "Mixed");

        mixedEditor.setTextInBufferRange(
          [
            [2, Infinity],
            [3, 0],
          ],
          "\r\n",
          { normalizeLineEndings: false },
        );
        await conditionPromise(() => lineEndingTile.element.textContent === "CRLF");

        assert.equal(mixedEditor.getText(), "Hello\r\nGoodbye\r\nMixed\r\n");
      });
    });

    describe("when the file editor owns its line-ending protocol", () => {
      it("uses its async value and dedicated change event instead of its buffer", async (t) => {
        const emitter = new Emitter();
        const fileEditor = lumine.workspace.buildTextEditor();
        let lineEndings = new Set(["\n"]);
        fileEditor.getLineEndings = t.mock.fn(() => Promise.resolve(lineEndings));
        fileEditor.onDidChangeLineEndings = t.mock.fn((callback) =>
          emitter.on("did-change", callback),
        );

        await lumine.workspace.open(fileEditor);
        await conditionPromise(() => lineEndingTile.element.textContent === "LF");

        assert.ok(fileEditor.getLineEndings.mock.callCount() > 0);
        assert.ok(fileEditor.onDidChangeLineEndings.mock.callCount() > 0);

        lineEndings = new Set(["\r\n"]);
        emitter.emit("did-change", lineEndings);
        await conditionPromise(() => lineEndingTile.element.textContent === "CRLF");

        assert.equal(fileEditor.getBuffer().getText(), "");
        emitter.dispose();
      });

      it("ignores an older asynchronous value that resolves after a newer one", async () => {
        const emitter = new Emitter();
        const requests = [];
        const fileEditor = lumine.workspace.buildTextEditor();
        fileEditor.getLineEndings = () =>
          new Promise((resolve) => {
            requests.push(resolve);
          });
        fileEditor.onDidChangeLineEndings = (callback) => emitter.on("did-change", callback);

        await lumine.workspace.open(fileEditor);
        await conditionPromise(() => requests.length === 1);

        emitter.emit("did-change");
        await conditionPromise(() => requests.length === 2);
        requests[1](new Set(["\r\n"]));
        await conditionPromise(() => lineEndingTile.element.textContent === "CRLF");

        requests[0](new Set(["\n"]));
        await timeoutPromise(20);

        assert.equal(lineEndingTile.element.textContent, "CRLF");
        emitter.dispose();
      });
    });
  });
});

function getTooltipText(element) {
  const [tooltip] = lumine.tooltips.findTooltips(element);
  return tooltip.getTitle();
}
