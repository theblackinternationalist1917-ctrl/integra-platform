import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteChoices } from '../src/renderer/js/noteChoices.js';
class Node {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.attrs = {}; this.events = {}; this.textContent = ''; this.value = ''; }
  append(...items) { for (const item of items) { item.parent=this; this.children.push(item); } }
  replaceChildren(...items) { this.children = items; }
  setAttribute(k,v) { this.attrs[k]=v; }
  addEventListener(k,fn) { this.events[k]=fn; }
  querySelectorAll(selector) { return walk(this).slice(1).filter(n=>selector.split(',').some(s=> {
    const attr=s.trim().match(/^\[([^=]+)="([^"]+)"\]$/);
    return attr ? n.attrs[attr[1]]===attr[2] : n.tagName===s.trim().toUpperCase();
  })); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  remove() { this.parent.children=this.parent.children.filter(n=>n!==this); }
  focus() { document.activeElement=this; }
  dispatchEvent(event) { this.events[event.type]?.(event); }
}
const walk=n=>[n,...n.children.flatMap(walk)];
const wait=()=>new Promise(r=>setImmediate(r));
test('note choices deduplicate paths and retain unavailable sources until removal', async t=>{
 const old=globalThis.document;globalThis.document={createElement:tag=>new Node(tag)};t.after(()=>{globalThis.document=old;});
 const picker=noteChoices({tree:async()=>[{kind:'file',path:'A.md'},{kind:'file',path:'B.md'}]},['A.md','Missing.md','A.md'],{multiple:true});
 await wait();assert.deepEqual(picker.value(),['A.md','Missing.md']);
 const menu=picker.element.querySelector('select');menu.value='B.md';menu.events.change();
 picker.element.querySelectorAll('button').find(n=>n.textContent==='Add source note').events.click();
 assert.deepEqual(picker.value(),['A.md','Missing.md','B.md']);
 picker.element.querySelector('[aria-label="Remove source Missing.md"]').events.click();
 assert.deepEqual(picker.value(),['A.md','B.md']);
});
