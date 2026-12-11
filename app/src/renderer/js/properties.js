/*
 * Frontmatter as an editable card, in place of the raw YAML.
 *
 * A block `Decoration.replace` over lines 1..close, with a widget that renders one row per
 * property. Editing a row rewrites exactly the lines that property occupies — never the
 * whole block — so anything `frontmatter.js` does not model survives untouched.
 *
 * The escape hatch is the point of the design, not an afterthought. The card is a view of
 * the text, never a replacement for it: the source button drops back to the YAML, and the
 * card returns by itself once the cursor leaves the block. That is the same rule the rest of
 * the editor follows — a construct shows its markers only while the cursor is inside it —
 * and it means there is no mode to get stuck in.
 */

import { StateField, StateEffect } from '@codemirror/state';
import { EditorView, Decoration, WidgetType } from '@codemirror/view';
import { parse, renderEntry, renderNew, TYPES } from './frontmatter.js';
import { buildCard } from './propertiesView.js';
import { blockWidget } from './blockWidget.js';
import { reading } from './livePreview.js';

/** Show the YAML for the block the cursor is about to enter. */
const showSource = StateEffect.define();

/**
 * Which control to focus once the card is rebuilt.
 *
 * Editing dispatches a document change, which redraws the widget and destroys the element
 * that was focused. Without this, adding a tag would drop focus after every single one.
 * Module-level because exactly one card can be mid-edit at a time.
 */
let refocus = null;

const sourceMode = StateField.define({
  create: () => false,
  update(active, tr) {
    for (const effect of tr.effects) if (effect.is(showSource)) return true;
    if (!active) return false;
    // Leaving the block puts the card back, so source mode cannot be a state you are stuck
    // in and there is no second button to find.
    const block = parse(tr.state.doc.toString());
    if (!block) return false;
    const head = tr.state.selection.main.head;
    return head <= tr.state.doc.line(block.close + 1).to;
  },
});

/** The document range the frontmatter block covers, or null. */
function blockRange(state, block) {
  return { from: state.doc.line(1).from, to: state.doc.line(block.close + 1).to };
}

class PropertiesWidget extends WidgetType {
  constructor(block) {
    super();
    this.block = block;
    // Two blocks that serialise the same produce the same card, so CodeMirror can skip the
    // rebuild — which is what keeps typing elsewhere in the note from redrawing this.
    this.key = JSON.stringify(block.entries.map((e) => [e.key, e.type, e.value]));
  }

  eq(other) {
    return other.key === this.key;
  }

  toDOM(view) {
    const { block } = this;

    /** Replace exactly the lines `entry` occupies. */
    const write = (entry, lines, focus) => {
      refocus = focus ?? null;
      const from = view.state.doc.line(entry.from + 1).from;
      const to = view.state.doc.line(entry.to + 1).to;
      view.dispatch({ changes: { from, to, insert: lines.join('\n') } });
    };

    const card = buildCard(block.entries, {
      setValue: (entry, value) => write(entry, renderEntry(entry, value), {
        key: entry.key,
        // A list keeps focus in its add-field so tags can be typed one after another.
        selector: entry.type === TYPES.LIST ? '.prop-chip-input' : null,
      }),

      setType: (entry, type) => {
        // Re-render through the new type rather than reinterpreting the text: going to a
        // list makes the current value its first item, and going to a boolean reads it as
        // one. Nothing is silently dropped that was not already empty.
        const next = { ...entry, type };
        const value = type === TYPES.LIST
          ? (Array.isArray(entry.value) ? entry.value : [entry.value].filter(Boolean))
          : (Array.isArray(entry.value) ? entry.value.join(', ') : entry.value);
        write(entry, renderEntry(next, value), { key: entry.key });
      },

      rename: (entry, key) => write({ ...entry, key }, renderEntry({ ...entry, key }, entry.value),
        { key }),

      remove: (entry) => {
        refocus = null;
        const from = view.state.doc.line(entry.from + 1).from;
        // Take the trailing newline too, or deleting a property leaves a blank line behind.
        const to = view.state.doc.line(entry.to + 1).to + 1;
        view.dispatch({ changes: { from, to: Math.min(to, view.state.doc.length), insert: '' } });
      },

      add: (key) => {
        refocus = { key, selector: '.prop-input, .prop-chip-input, input[type=checkbox]' };
        const close = view.state.doc.line(block.close + 1);
        view.dispatch({ changes: { from: close.from, insert: `${renderNew(key).join('\n')}\n` } });
      },

      showSource: () => {
        view.dispatch({
          effects: showSource.of(true),
          // Land the cursor in the block: the card comes back when it leaves, so putting it
          // anywhere else would flip straight back before it was ever seen.
          selection: { anchor: view.state.doc.line(2).from },
        });
        view.focus();
      },
    });

    if (refocus) {
      const { key, selector } = refocus;
      refocus = null;
      // Queued, because the card is returned here and inserted by CodeMirror afterwards —
      // focusing an element that is not in the document yet does nothing.
      queueMicrotask(() => {
        const row = card.querySelector(`[data-key="${CSS.escape(key)}"]`);
        const target = row?.querySelector(selector || '.prop-input, .prop-chip-input');
        target?.focus();
        if (target?.select && target.type === 'text') target.select();
      });
    }

    return blockWidget(card);
  }

  /**
   * Events inside the card are the card's own.
   *
   * The default already returns true; it is stated here because getting it wrong makes every
   * click move the cursor instead of reaching the input, and that is a confusing bug to meet
   * without the reason written down.
   */
  ignoreEvent() {
    return true;
  }
}

const cards = StateField.define({
  create: (state) => build(state),
  update(deco, tr) {
    // A cursor move only matters when it is the one that ends source mode, so the common
    // case — moving around the body of a note — reparses nothing.
    const toggled = tr.startState.field(sourceMode, false) !== tr.state.field(sourceMode, false)
      || tr.startState.facet(reading) !== tr.state.facet(reading);
    if (!tr.docChanged && !toggled) return deco;
    return build(tr.state);
  },
  provide: (field) => EditorView.decorations.from(field),
});

function build(state) {
  const read = state.facet(reading);
  if (!read && state.field(sourceMode, false)) return Decoration.none;
  const block = parse(state.doc.toString());
  if (!block) return Decoration.none;

  const { from, to } = blockRange(state, block);
  if (read) {
    // Reading view hides the frontmatter outright: it is data about the note, not the note.
    // The blank lines after it go too, so the text starts at the top of the page.
    let last = block.close + 1;
    while (last < state.doc.lines && state.doc.line(last + 1).text.trim() === '') last += 1;
    return Decoration.set([Decoration.replace({ block: true }).range(from, state.doc.line(last).to)]);
  }
  return Decoration.set([
    Decoration.replace({ widget: new PropertiesWidget(block), block: true }).range(from, to),
  ]);
}

/** The extension. Order matters only in that `sourceMode` must exist before `cards` reads it. */
export function properties() {
  return [sourceMode, cards];
}
