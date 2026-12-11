/*
 * Code blocks: highlighted by language, labelled, and set on a panel.
 *
 * The languages are the ones whose parsers already ship with the markdown package —
 * JavaScript, TypeScript, JSX, JSON, CSS and HTML — so this costs no new dependency. Any
 * other fence is set in mono, unhighlighted, as before.
 *
 * Colours are the app's two, not a rainbow theme: keywords in the accent, strings and
 * numbers in ink, comments faint. Enough to read structure; not enough to shout.
 */

import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { javascriptLanguage, typescriptLanguage, jsxLanguage, tsxLanguage } from '@codemirror/lang-javascript';
import { cssLanguage } from '@codemirror/lang-css';
import { htmlLanguage } from '@codemirror/lang-html';
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { Decoration, ViewPlugin, WidgetType } from '@codemirror/view';
import { tags } from '@lezer/highlight';

const LANGUAGES = {
  js: javascriptLanguage, javascript: javascriptLanguage, mjs: javascriptLanguage, json: javascriptLanguage,
  ts: typescriptLanguage, typescript: typescriptLanguage, jsx: jsxLanguage, tsx: tsxLanguage,
  css: cssLanguage, html: htmlLanguage, xml: htmlLanguage, svg: htmlLanguage,
};

const codeStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword, tags.operatorKeyword], class: 'tok-c-kw' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], class: 'tok-c-str' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], class: 'tok-c-lit' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], class: 'tok-c-cmt' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], class: 'tok-c-fn' },
  { tag: [tags.typeName, tags.className, tags.tagName], class: 'tok-c-type' },
  { tag: [tags.propertyName, tags.attributeName], class: 'tok-c-prop' },
]);

/** Markdown, with code fences parsed in their own language where one is known. */
export function markdownWithCode() {
  return [
    markdown({ base: markdownLanguage, codeLanguages: (info) => LANGUAGES[info.trim().toLowerCase()] ?? null }),
    syntaxHighlighting(codeStyle),
  ];
}

class LabelWidget extends WidgetType {
  constructor(text) { super(); this.text = text; }
  eq(other) { return other.text === this.text; }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-code-label';
    el.textContent = this.text;
    return el;
  }
  ignoreEvent() { return false; }
}

/** The fence's language, `js`, drawn as a small label rather than a line of text. */
function labels(view) {
  const decos = [];
  const { state } = view;
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter(node) {
        if (node.name !== 'CodeInfo') return;
        const line = state.doc.lineAt(node.from);
        if (state.selection.ranges.some((r) => r.from <= line.to && r.to >= line.from)) return;
        decos.push(Decoration.replace({ widget: new LabelWidget(state.sliceDoc(node.from, node.to)) }).range(node.from, node.to));
      },
    });
  }
  return Decoration.set(decos, true);
}

export const codeLabels = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = labels(view); }
  update(u) { if (u.docChanged || u.selectionSet || u.viewportChanged) this.decorations = labels(u.view); }
}, { decorations: (p) => p.decorations });
