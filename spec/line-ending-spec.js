const windowService = require("./helpers/window-service");
const { Emitter, TextEditor } = require("lumine");
const path = require("path");
const { createRequire } = require("node:module");

describe("line ending selector", () => {
  let helpers, lineEndingTile, Selector;

  beforeEach(async () => {
    jasmine.useRealClock();
    jasmine.attachToDOM(lumine.workspace.getElement());

    await lumine.packages.activatePackage("status-bar");

    const pack = await lumine.packages.activatePackage("line-ending");
    const currentRequire = createRequire(path.join(pack.path, "package.json"));
    helpers = currentRequire("./lib/helpers");
    ({ Selector } = currentRequire("./lib/selector"));

    await timeoutPromise(1);

    const statusBar = lumine.workspace.getFooterPanels()[0].getItem();
    expect(statusBar.getRightTiles()).toEqual([]);
    // Exercise the real first-use boundary before testing the tile's updates.
    const firstEditor = await lumine.workspace.open();
    lineEndingTile = statusBar.getRightTiles()[0].getItem();
    lumine.workspace.paneForItem(firstEditor).removeItem(firstEditor);
    firstEditor.destroy();
    expect(lineEndingTile.element.className).toMatch(/line-ending-tile/);
    expect(lineEndingTile.element.textContent).toBe("");
  });

  it("destroys its tile when the status-bar service edge disappears", async () => {
    await lumine.workspace.open();
    const tile = { destroy: jasmine.createSpy("destroy") };
    const mainModule = lumine.packages.getActivePackage("line-ending").mainModule;
    const registration = mainModule.consumeStatusBar(
      windowService({
        addRightTile() {
          return tile;
        },
      }),
    );

    registration.dispose();
    expect(tile.destroy).toHaveBeenCalled();
  });

  it("updates the tile from metadata without reading atomic change strings", async () => {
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
    spyOn(buffer, "getLineEndings").and.callFake(() => new Set(["\r\n"]));
    expect(() => buffer.emitter.emit("did-change-text", change)).not.toThrow();
    await conditionPromise(() => lineEndingTile.element.textContent === "CRLF");
  });

  it("converts large snapshots atomically and preserves undo without a whole-text read", async () => {
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    const text = "abc\r\ndef\nghi\rjkl\n".repeat(70000);
    buffer.setText(text);
    const original = buffer.getTextSnapshot();
    spyOn(buffer, "getText").and.throwError("Whole-document read");
    const main = lumine.packages.getActivePackage("line-ending").mainModule;
    await main.setLineEnding(editor, "\r\n");
    expect(buffer.getLineEndings()).toEqual(new Set(["\r\n"]));
    expect(buffer.getTextSnapshot().slice(0, 20)).toBe("abc\r\ndef\r\nghi\rjkl\r\na");
    editor.undo();
    expect(buffer.getTextSnapshot().equals(original)).toBe(true);
  });

  it("drops a pending large conversion after a path round trip", async () => {
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    editor.setText("x".repeat(1024 * 1024 + 1) + "\r\n");
    const before = buffer.getTextSnapshot();
    const preferred = buffer.getPreferredLineEnding();
    const error = spyOn(lumine.notifications, "addError");
    const main = lumine.packages.getActivePackage("line-ending").mainModule;
    const result = main.setLineEnding(editor, "\n");
    buffer.setPath(__filename);
    buffer.setPath(null);
    expect(await result).toBeFalse();
    expect(buffer.getTextSnapshot().equals(before)).toBeTrue();
    expect(buffer.getPreferredLineEnding()).toBe(preferred);
    expect(error).not.toHaveBeenCalled();
  });

  it("converts a large document with custom range tracking and retains cursor and undo", async () => {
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
    spyOn(buffer, "getText").and.throwError("Whole-document read");
    const main = lumine.packages.getActivePackage("line-ending").mainModule;
    await main.setLineEnding(editor, "\r\n");
    expect(buffer.getLineEndings()).toEqual(new Set(["\r\n"]));
    expect(buffer.getTextSnapshot().slice(prefix.length + 1)).toBe("abc\r\ndef\r\nghi\rjkl\r\n");
    expect(tracked).toEqual(["\nabc\r\ndef\r\nghi\rjkl\n"]);
    expect(editor.getCursorBufferPosition()).toEqual([2, 2]);
    editor.undo();
    expect(buffer.getTextSnapshot().equals(original)).toBe(true);
  });

  it("keeps an already uniform document unchanged when selecting its ending", async () => {
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    editor.setText("line\n".repeat(220000));
    const original = buffer.getTextSnapshot();
    spyOn(buffer, "replaceAllMatches").and.throwError("Unnecessary document scan");
    spyOn(buffer, "getText").and.throwError("Whole-document read");
    await lumine.packages.getActivePackage("line-ending").mainModule.setLineEnding(editor, "\n");
    expect(buffer.getPreferredLineEnding()).toBe("\n");
    expect(buffer.getTextSnapshot().equals(original)).toBe(true);
  });

  it("records the chosen ending when an atomic edit commits before a listener fails", async () => {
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
    spyOn(buffer, "getText").and.throwError("Whole-document read");
    spyOn(lumine.notifications, "addError");
    try {
      await expectAsync(
        lumine.packages.getActivePackage("line-ending").mainModule.setLineEnding(editor, "\n"),
      ).toBeRejectedWith(jasmine.objectContaining({ committed: true, replacementCount: 2 }));
    } finally {
      listener.dispose();
    }
    expect(observedEnding).toBe("\n");
    expect(buffer.getLineEndings()).toEqual(new Set(["\n"]));
    expect(lumine.notifications.addError).toHaveBeenCalledWith(
      "Line endings changed, but a change listener failed",
      { detail: "All 2 replacements were committed, but an observer failed", dismissable: true },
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
      expect(() => main.setLineEnding(editor, "\n")).toThrowError("Edit blocked");
    } finally {
      listener.dispose();
    }
    expect(buffer.getText()).toBe("line\r\n");
    expect(buffer.getPreferredLineEnding()).toBe("\r\n");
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
      expect(() => main.setLineEnding(editor, "\n")).toThrow(failure);
    } finally {
      listener.dispose();
    }
    expect(buffer.getText()).toBe("line\n");
    expect(buffer.getPreferredLineEnding()).toBe("\n");
    buffer.undo();
    expect(buffer.getText()).toBe("line\r\n");
  });

  it("keeps the previous preference when an enclosing transaction rolls back", async () => {
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    buffer.setText("line\r\n");
    buffer.setPreferredLineEnding("\r\n");
    const main = lumine.packages.getActivePackage("line-ending").mainModule;

    expect(() =>
      buffer.transact(() => {
        main.setLineEnding(editor, "\n");
        expect(buffer.getText()).toBe("line\n");
        throw new Error("Transaction aborted");
      }),
    ).toThrowError("Transaction aborted");

    expect(buffer.getText()).toBe("line\r\n");
    expect(buffer.getPreferredLineEnding()).toBe("\r\n");
  });

  it("keeps the previous preference if an edit invalidates a prepared conversion", async () => {
    const editor = await lumine.workspace.open();
    const buffer = editor.getBuffer();
    const text = "x".repeat(1024 * 1024) + "\nline\r\n";
    buffer.setText(text);
    buffer.setPreferredLineEnding("\n");
    spyOn(lumine.notifications, "addError");
    const main = lumine.packages.getActivePackage("line-ending").mainModule;
    const conversion = main.setLineEnding(editor, "\r\n");
    buffer.append("new text");
    await expectAsync(conversion).toBeRejected();
    expect(buffer.getPreferredLineEnding()).toBe("\n");
    expect(buffer.getTextSnapshot().slice(-15)).toBe("\nline\r\nnew text");
  });

  describe("Commands", () => {
    let editor, editorElement;

    beforeEach(async () => {
      const e = await lumine.workspace.open(path.join(__dirname, "fixtures", "mixed-endings.md"));
      editor = e;
      editorElement = lumine.views.getView(editor);
      jasmine.attachToDOM(editorElement);
    });

    it("does not register conversion commands on mini editors", () => {
      const miniEditor = lumine.workspace.buildTextEditor({ mini: true });
      const miniElement = lumine.views.getView(miniEditor);

      try {
        const commands = lumine.commands
          .findCommands({ target: miniElement })
          .map((command) => command.name);
        expect(commands).not.toContain("line-ending:convert-to-lf");
        expect(commands).not.toContain("line-ending:convert-to-crlf");
      } finally {
        miniEditor.destroy();
      }
    });

    describe('When "line-ending:convert-to-lf" is run', () => {
      it("converts the file to LF line endings", () => {
        editorElement.focus();
        lumine.commands.dispatch(document.activeElement, "line-ending:convert-to-lf");
        expect(editor.getText()).toBe("Hello\nGoodbye\nMixed\n");
      });
    });

    describe('When "line-ending:convert-to-crlf" is run', () => {
      it("converts the file to CRLF line endings", () => {
        editorElement.focus();
        lumine.commands.dispatch(document.activeElement, "line-ending:convert-to-crlf");
        expect(editor.getText()).toBe("Hello\r\nGoodbye\r\nMixed\r\n");
      });
    });

    it("converts the active file editor when dispatched from an embedded editor", () => {
      const cellText = editor.getText();
      const fileEditor = lumine.workspace.buildTextEditor();
      fileEditor.setLineEnding = jasmine.createSpy("setLineEnding");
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

      expect(fileEditor.setLineEnding).toHaveBeenCalledWith("\r\n");
      expect(editor.getText()).toBe(cellText);
      pane.removeItem(richItem);
      pane.activateItem(editor);
      fileEditor.destroy();
    });

    it("converts a rich view's file when its dormant editor is targeted in command mode", async () => {
      const pane = lumine.workspace.getCenter().getActivePane();
      const fileEditor = lumine.workspace.buildTextEditor();
      const cellEditor = lumine.workspace.buildTextEditor();
      const cellElement = lumine.views.getView(cellEditor);
      const host = document.createElement("div");
      const cellText = "Cell\r\nsource\r\n";
      cellEditor.setText(cellText);
      fileEditor.setLineEnding = jasmine.createSpy("setLineEnding");
      host.getTitle = () => "Rich file";
      host.canCopy = () => false;
      host.getFileTextEditor = () => fileEditor;
      host.getActiveEmbeddedTextEditor = () => null;
      host.onDidChangeActiveTextEditors = () => ({ dispose() {} });
      host.appendChild(cellElement);
      pane.activateItem(host);

      try {
        expect(lumine.workspace.getActiveEmbeddedTextEditor()).toBeUndefined();

        lumine.commands.dispatch(cellElement, "line-ending:convert-to-lf");

        expect(fileEditor.setLineEnding).toHaveBeenCalledWith("\n");
        expect(cellEditor.getText()).toBe(cellText);
      } finally {
        await pane.destroyItem(host, true);
        cellEditor.destroy();
        fileEditor.destroy();
      }
    });

    it("retains the dispatch target when it is not the active embedded editor", () => {
      const activeEditor = lumine.workspace.buildTextEditor();
      activeEditor.setText("Active\n");
      spyOn(lumine.workspace, "getActiveEmbeddedTextEditor").and.returnValue(activeEditor);
      spyOn(lumine.workspace, "getActiveFileTextEditor").and.returnValue(activeEditor);

      lumine.commands.dispatch(editorElement, "line-ending:convert-to-lf");

      expect(editor.getText()).toBe("Hello\nGoodbye\nMixed\n");
      expect(activeEditor.getText()).toBe("Active\n");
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

        expect(rowNames(view)).toEqual(["LF", "CRLF", "Mixed"]);
        expect(view.getElement().querySelector("li.active").dataset.lineEnding).toBe("Mixed");
      });

      it("refuses to apply Mixed and says why, without closing", async () => {
        const view = await showSelector();
        const before = editor.getText();

        await view.selectIndex(rowNames(view).indexOf("Mixed"));
        await view.confirmSelection();

        expect(editor.getText()).toBe(before);
        expect(lumine.workspace.getModalPanels()[0].isVisible()).toBe(true);
        expect(view.getStatus().message).toContain("Pick LF or CRLF");
      });

      it("offers only the two real endings when the file agrees with itself, ticking the one it uses", async () => {
        await lumine.workspace.open(path.join(__dirname, "fixtures", "unix-endings.md"));
        const view = await showSelector();

        expect(rowNames(view)).toEqual(["LF", "CRLF"]);
        expect(view.getElement().querySelector("li.active").dataset.lineEnding).toBe("LF");
      });

      it("applies a real ending and closes", async () => {
        const view = await showSelector();

        await view.selectIndex(rowNames(view).indexOf("CRLF"));
        await view.confirmSelection();

        expect(editor.getText()).toBe("Hello\r\nGoodbye\r\nMixed\r\n");
        expect(lumine.workspace.getModalPanels()[0].isVisible()).toBe(false);
      });

      it("applies an asynchronous file protocol to the editor captured on open", async () => {
        const fileEditor = lumine.workspace.buildTextEditor();
        fileEditor.getLineEndings = () => Promise.resolve(new Set(["\n"]));
        fileEditor.setLineEnding = jasmine.createSpy("setLineEnding");
        await lumine.workspace.open(fileEditor, { pending: false });
        expect(lumine.workspace.getActiveFileTextEditor()).toBe(fileEditor);

        const view = await showSelector();
        const otherEditor = await lumine.workspace.open("", { pending: false });
        expect(fileEditor.isDestroyed()).toBe(false);
        otherEditor.setLineEnding = jasmine.createSpy("otherSetLineEnding");
        await view.selectIndex(rowNames(view).indexOf("CRLF"));
        await view.confirmSelection();

        expect(fileEditor.setLineEnding).toHaveBeenCalledWith("\r\n");
        expect(otherEditor.setLineEnding).not.toHaveBeenCalled();
      });

      it("forgets its captured editor when cancelled", async () => {
        const selector = new Selector([
          { name: "LF", value: "\n" },
          { name: "CRLF", value: "\r\n" },
        ]);

        try {
          await selector.show(editor, new Set(["\n"]));
          expect(selector.editor).toBe(editor);

          selector.lineEndingListHost.cancel();

          expect(selector.editor).toBeNull();
        } finally {
          selector.dispose();
        }
      });
    });
  });

  describe("Status bar tile", () => {
    describe("when an empty file is opened", () => {
      it("uses CRLF on Windows", async () => {
        await new Promise((done) => {
          spyOn(helpers, "getProcessPlatform").and.returnValue("win32");

          lumine.workspace.open("").then((editor) => {
            const subscription = lineEndingTile.onDidChange(() => {
              subscription.dispose();
              expect(lineEndingTile.element.textContent).toBe("CRLF");
              expect(editor.getBuffer().getPreferredLineEnding()).toBe("\r\n");
              expect(getTooltipText(lineEndingTile.element)).toBe(
                "File uses CRLF (Windows) line endings. Click to select line endings.",
              );
              done();
            });
          });
        });
      });

      it("uses LF on Unix platforms", async () => {
        await new Promise((done) => {
          spyOn(helpers, "getProcessPlatform").and.returnValue("darwin");

          lumine.workspace.open("").then((editor) => {
            const subscription = lineEndingTile.onDidChange(() => {
              subscription.dispose();
              expect(lineEndingTile.element.textContent).toBe("LF");
              expect(editor.getBuffer().getPreferredLineEnding()).toBe("\n");
              expect(getTooltipText(lineEndingTile.element)).toBe(
                "File uses LF (Unix) line endings. Click to select line endings.",
              );

              done();
            });
          });
        });
      });

      describe('when the "defaultLineEnding" setting is set to "LF"', () => {
        beforeEach(() => {
          lumine.config.set("line-ending.defaultLineEnding", "LF");
        });

        it("uses LF line endings, regardless of the platform", async () => {
          await new Promise((done) => {
            spyOn(helpers, "getProcessPlatform").and.returnValue("win32");

            lumine.workspace.open("").then((editor) => {
              lineEndingTile.onDidChange(() => {
                expect(lineEndingTile.element.textContent).toBe("LF");
                expect(editor.getBuffer().getPreferredLineEnding()).toBe("\n");
                done();
              });
            });
          });
        });
      });

      describe('when the "defaultLineEnding" setting is set to "CRLF"', () => {
        beforeEach(() => {
          lumine.config.set("line-ending.defaultLineEnding", "CRLF");
        });

        it("uses CRLF line endings, regardless of the platform", async () => {
          await new Promise((done) => {
            lumine.workspace.open("").then((editor) => {
              lineEndingTile.onDidChange(() => {
                expect(lineEndingTile.element.textContent).toBe("CRLF");
                expect(editor.getBuffer().getPreferredLineEnding()).toBe("\r\n");
                done();
              });
            });
          });
        });
      });
    });

    describe("when a file is opened that contains only CRLF line endings", () => {
      it('displays "CRLF" as the line ending', async () => {
        await new Promise((done) => {
          lumine.workspace.open(path.join(__dirname, "fixtures", "windows-endings.md")).then(() => {
            lineEndingTile.onDidChange(() => {
              expect(lineEndingTile.element.textContent).toBe("CRLF");
              done();
            });
          });
        });
      });
    });

    describe("when a file is opened that contains only LF line endings", () => {
      it('displays "LF" as the line ending', async () => {
        await new Promise((done) => {
          lumine.workspace
            .open(path.join(__dirname, "fixtures", "unix-endings.md"))
            .then((editor) => {
              lineEndingTile.onDidChange(() => {
                expect(lineEndingTile.element.textContent).toBe("LF");
                expect(editor.getBuffer().getPreferredLineEnding()).toBe(null);
                done();
              });
            });
        });
      });
    });

    describe("when a file is opened that contains mixed line endings", () => {
      it('displays "Mixed" as the line ending', async () => {
        await new Promise((done) => {
          lumine.workspace.open(path.join(__dirname, "fixtures", "mixed-endings.md")).then(() => {
            lineEndingTile.onDidChange(() => {
              expect(lineEndingTile.element.textContent).toBe("Mixed");
              done();
            });
          });
        });
      });
    });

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
        jasmine.attachToDOM(lumine.views.getView(lumine.workspace));

        await new Promise((done) =>
          lumine.workspace
            .open(path.join(__dirname, "fixtures", "unix-endings.md"))
            .then(() => lineEndingTile.onDidChange(done)),
        );
      });

      describe("when the text editor has focus", () => {
        it("opens the line ending selector modal for the text editor", async () => {
          lumine.workspace.getCenter().activate();
          const item = lumine.workspace.getActivePaneItem();
          expect(item.getFileName && item.getFileName()).toBe("unix-endings.md");

          await clickTile();

          expect(lineEndingModal.isVisible()).toBe(true);
          expect(lineEndingSelector.getElement().contains(document.activeElement)).toBe(true);
          let listItems = lineEndingSelector.getElement().querySelectorAll("li");
          expect(listItems[0].textContent).toBe("LF");
          expect(listItems[1].textContent).toBe("CRLF");
        });
      });

      describe("when the text editor does not have focus", () => {
        it("opens the line ending selector modal for the active text editor", async () => {
          lumine.workspace.getLeftDock().activate();
          const item = lumine.workspace.getActivePaneItem();
          expect(item instanceof TextEditor).toBe(false);

          await clickTile();

          expect(lineEndingModal.isVisible()).toBe(true);
          expect(lineEndingSelector.getElement().contains(document.activeElement)).toBe(true);
          let listItems = lineEndingSelector.getElement().querySelectorAll("li");
          expect(listItems[0].textContent).toBe("LF");
          expect(listItems[1].textContent).toBe("CRLF");
        });
      });

      describe("when selecting a different line ending for the file", () => {
        it("changes the line endings in the buffer", async () => {
          await clickTile();

          const lineEndingChangedPromise = new Promise((resolve) => {
            lineEndingTile.onDidChange(() => {
              expect(lineEndingTile.element.textContent).toBe("CRLF");
              const editor = lumine.workspace.getActiveTextEditor();
              expect(editor.getText()).toBe("Hello\r\nGoodbye\r\nUnix\r\n");
              expect(editor.getBuffer().getPreferredLineEnding()).toBe("\r\n");
              resolve();
            });
          });

          lineEndingSelector.getQueryEditor().setText("CR");
          await lineEndingSelector.confirmSelection();
          expect(lineEndingModal.isVisible()).toBe(false);

          await lineEndingChangedPromise;
        });
      });

      describe("when modal is exited", () => {
        it("leaves the tile selection as-is", async () => {
          await clickTile();

          lineEndingModal.hide();
          expect(lineEndingTile.element.textContent).toBe("LF");
        });
      });
    });

    describe("closing the last text editor", () => {
      it("displays no line ending in the status bar", async () => {
        await lumine.workspace.open(path.join(__dirname, "fixtures", "unix-endings.md"));
        lumine.workspace.getActivePane().destroy();
        expect(lineEndingTile.element.textContent).toBe("");
      });
    });

    describe("when the buffer's line endings change", () => {
      let editor;

      beforeEach(async () => {
        await new Promise((done) => {
          lumine.workspace.open(path.join(__dirname, "fixtures", "unix-endings.md")).then((e) => {
            editor = e;
            lineEndingTile.onDidChange(done);
          });
        });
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

        expect(lineEndingTile.element.textContent).toBe("LF");
        expect(getTooltipText(lineEndingTile.element)).toBe(
          "File uses LF (Unix) line endings. Click to select line endings.",
        );

        await new Promise((done) => {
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
          lineEndingTile.onDidChange(done);
        });

        expect(tileUpdateCount).toBe(1);
        expect(lineEndingTile.element.textContent).toBe("Mixed");
        expect(getTooltipText(lineEndingTile.element)).toBe(
          "File uses mixed line endings. Click to select line endings.",
        );

        await new Promise((done) => {
          lumine.commands.dispatch(editor.getElement(), "line-ending:convert-to-crlf");
          lineEndingTile.onDidChange(done);
        });

        expect(tileUpdateCount).toBe(2);
        expect(lineEndingTile.element.textContent).toBe("CRLF");
        expect(getTooltipText(lineEndingTile.element)).toBe(
          "File uses CRLF (Windows) line endings. Click to select line endings.",
        );

        await new Promise((done) => {
          lumine.commands.dispatch(editor.getElement(), "line-ending:convert-to-lf");
          lineEndingTile.onDidChange(done);
        });

        expect(tileUpdateCount).toBe(3);
        expect(lineEndingTile.element.textContent).toBe("LF");

        editor.setTextInBufferRange(
          [
            [0, 0],
            [0, 0],
          ],
          "\n",
        );

        await timeoutPromise(100);

        expect(tileUpdateCount).toBe(3);
      });

      it("rescans when the removed text starts with a line ending", async () => {
        const mixedEditor = await lumine.workspace.open(
          path.join(__dirname, "fixtures", "mixed-endings.md"),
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

        expect(mixedEditor.getText()).toBe("Hello\r\nGoodbye\r\nMixed\r\n");
      });
    });

    describe("when the file editor owns its line-ending protocol", () => {
      it("uses its async value and dedicated change event instead of its buffer", async () => {
        const emitter = new Emitter();
        const fileEditor = lumine.workspace.buildTextEditor();
        let lineEndings = new Set(["\n"]);
        fileEditor.getLineEndings = jasmine
          .createSpy("getLineEndings")
          .and.callFake(() => Promise.resolve(lineEndings));
        fileEditor.onDidChangeLineEndings = jasmine
          .createSpy("onDidChangeLineEndings")
          .and.callFake((callback) => emitter.on("did-change", callback));

        await lumine.workspace.open(fileEditor);
        await conditionPromise(() => lineEndingTile.element.textContent === "LF");

        expect(fileEditor.getLineEndings).toHaveBeenCalled();
        expect(fileEditor.onDidChangeLineEndings).toHaveBeenCalled();

        lineEndings = new Set(["\r\n"]);
        emitter.emit("did-change", lineEndings);
        await conditionPromise(() => lineEndingTile.element.textContent === "CRLF");

        expect(fileEditor.getBuffer().getText()).toBe("");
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

        expect(lineEndingTile.element.textContent).toBe("CRLF");
        emitter.dispose();
      });
    });
  });
});

function getTooltipText(element) {
  const [tooltip] = lumine.tooltips.findTooltips(element);
  return tooltip.getTitle();
}
