'use strict';
/*
 * `--shot <path>` renders the main window to a PNG and quits.
 *
 * `webContents.capturePage()` photographs the window from inside the app, which needs no
 * screen-recording permission — unlike OS screenshot tools. Optional `--press`, `--click`,
 * `--text`, `--shot-bar`, and `--shot-delay` flags drive the real window before capture.
 */
const fsSync = require('node:fs');

function scheduleShot(win, { app, shot, argValue, argv = process.argv }) {
  if (!shot) return;
  // A beat for fonts and the first paint; capturing on `ready-to-show` alone catches an
  // unstyled frame often enough to be misleading.
  setTimeout(async () => {
    const probe = await win.webContents.executeJavaScript(`(() => {
      const bar = document.querySelector('.titlebar');
      // The first *interactive* control, not the first element: the vault name is
      // absolutely centred, so taking whatever comes first made the overlap check pass
      // trivially the moment the last button left the bar.
      const first = bar?.querySelector('button, [role="button"], input');
      return {
        platformAttr: document.body.dataset.platform ?? '(unset)',
        titlebarInset: getComputedStyle(document.body).getPropertyValue('--titlebar-inset').trim(),
        barPaddingLeft: bar ? getComputedStyle(bar).paddingLeft : '(no bar)',
        firstControlLeft: first ? Math.round(first.getBoundingClientRect().left) : null,
        firstControl: first?.id || first?.className || '(none)',
        // The one fact that distinguishes "styled correctly" from "actually running":
        // CodeMirror creates .cm-editor, and only if its modules resolved.
        editorMounted: Boolean(document.querySelector('.cm-editor')),
      };
    })()`);
    console.log('probe ' + JSON.stringify(probe));

    // `--press <combo>` dispatches a real keydown through the real listener.
    // (Not `--type`: reserved Chromium switch.)
    const press = argValue('--press');
    if (press) {
      const parts = press.toLowerCase().split('+');
      const key = parts.pop();
      await win.webContents.executeJavaScript(`(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', {
          key: ${JSON.stringify(key)},
          ctrlKey: ${parts.includes('ctrl')},
          metaKey: ${parts.includes('cmd')},
          shiftKey: ${parts.includes('shift')},
          altKey: ${parts.includes('alt')},
          bubbles: true, cancelable: true,
        }));
      })()`);
      await new Promise((resolve) => setTimeout(resolve, 600));
    }

    const clickTarget = argValue('--click');
    if (clickTarget) {
      const report = await win.webContents.executeJavaScript(`(() => {
        const node = document.querySelector(${JSON.stringify(clickTarget)});
        if (!node) return { found: false };
        node.click();
        const focused = document.activeElement;
        const listId = focused?.getAttribute?.('list');
        const list = listId && document.getElementById(listId);
        const style = getComputedStyle(node);
        return {
          found: true,
          focused: focused?.className || focused?.tagName,
          list: listId || null,
          options: list ? [...list.options].map((o) => o.value) : [],
          color: style.color,
          background: style.backgroundColor,
          opacity: style.opacity,
          padding: style.padding,
          box: (() => {
            const r = node.getBoundingClientRect();
            return { left: Math.round(r.left), width: Math.round(r.width) };
          })(),
        };
      })()`);
      console.log(`click ${JSON.stringify(report)}`);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }

    const typed = argValue('--text');
    if (typed) {
      const where = await win.webContents.executeJavaScript(`(() => {
        let field = document.activeElement;
        if (!field || field === document.body) {
          field = document.querySelector('.cm-content');
          field?.focus();
        }
        if (!field) return 'nothing focused';
        if (field.isContentEditable) {
          document.execCommand('insertText', false, ${JSON.stringify(typed)});
          return 'the editor';
        }
        field.value = ${JSON.stringify(typed)};
        field.dispatchEvent(new Event('input', { bubbles: true }));
        return 'a field';
      })()`);
      console.log(`typed into ${where}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }

    const image = argv.includes('--shot-bar')
      ? await win.webContents.capturePage({ x: 0, y: 0, width: 1280, height: 40 })
      : await win.webContents.capturePage();
    fsSync.writeFileSync(shot, image.toPNG());
    console.log(`captured ${shot}`);
    app.exit(0);
  }, Number(argValue('--shot-delay')) || 1200);
}

module.exports = { scheduleShot };
