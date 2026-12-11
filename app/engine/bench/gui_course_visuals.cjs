'use strict';
// Diverse visual media in the real course player, with no AI provider configured.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { launch } = require('./gui_cdp');
(async () => {
  const out = path.resolve(__dirname, 'results/gui-course-visuals'); await fs.mkdir(out, { recursive: true });
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-course-visuals-'));
  const vault = path.join(base, 'vault'), profile = path.join(base, 'profile');
  await fs.mkdir(vault); await fs.mkdir(profile); await fs.writeFile(path.join(vault, 'Welcome.md'), '# Visual course fixture');
  const common = { title: '', alt: '', purpose: '', caption: '' };
  const diagram = { ...common, kind: 'diagram', title: 'From observation to explanation', alt: 'Observations inform a hypothesis; a prediction guides a test.', purpose: 'Follow the relationship between evidence and testing.',
    nodes: [{ id: 'o', label: 'Observation', detail: 'Notice a repeatable pattern.' }, { id: 'h', label: 'Hypothesis', detail: 'Propose a possible explanation.' }, { id: 't', label: 'Test', detail: 'Compare predictions with results.' }],
    edges: [{ from: 'o', to: 'h', label: 'suggests' }, { from: 'h', to: 't', label: 'predicts' }] };
  const visuals = [diagram,
    { ...diagram, title: 'A request and response', layout: 'sequence', nodes: [{ id: 'a', label: 'Client' }, { id: 'b', label: 'Server' }], edges: [{ from: 'a', to: 'b', label: 'Request' }, { from: 'b', to: 'a', label: 'Response' }] },
    { ...diagram, title: 'States of a task', layout: 'state', nodes: [{ id: 'a', label: 'Ready' }, { id: 'b', label: 'Running' }, { id: 'c', label: 'Complete' }], edges: [{ from: 'a', to: 'b', label: 'Start' }, { from: 'b', to: 'c', label: 'Finish' }] },
    { ...common, kind: 'comparison', title: 'Observation and inference', alt: 'Observation describes what was seen; inference explains it.', purpose: 'Separate evidence from an explanation.', columns: ['Observation', 'Inference'], rows: [{ label: 'Example', cells: ['The metal expanded when heated.', 'Heating changes the particle arrangement.'] }, { label: 'Role', cells: ['Records evidence', 'Interprets evidence'] }] },
    { ...common, kind: 'chart', chart: 'bar', title: 'Comparing illustrative groups', alt: 'Group A has two items and group B has four.', purpose: 'Compare the group sizes.', caption: 'Illustrative values for practice.', dataNote: 'Illustrative data, not a measured study.', xLabel: 'Group', yLabel: 'Number of objects', series: [{ label: 'Objects', values: [{ x: 1, y: 2, label: 'A' }, { x: 2, y: 4, label: 'B' }] }] },
    { ...common, kind: 'chart', chart: 'line', title: 'An illustrative changing quantity', alt: 'The value rises from two to six over three times.', purpose: 'Read change over time.', caption: 'Illustrative data.', dataNote: 'Illustrative values.', xLabel: 'Time', yLabel: 'Quantity', series: [{ label: 'Quantity', values: [{ x: 0, y: 2 }, { x: 1, y: 3 }, { x: 2, y: 6 }] }] },
    { ...common, kind: 'map', title: 'Two supplied coordinates', alt: 'Site A is northeast of site B.', purpose: 'Read relative positions using latitude and longitude.', dataNote: 'Fixture coordinates; schematic without a basemap.', places: [{ label: 'Site A', lat: 41, lon: -80 }, { label: 'Site B', lat: 40, lon: -81 }] },
    { ...common, kind: 'formula', title: 'A mathematical relationship', alt: 'The integral of x squared from zero to one equals one third.', purpose: 'Connect the area under a curve to an integral.', tex: '\\int_0^1 x^2\\,dx=\\frac{1}{3}' },
    { ...common, kind: 'geometry', title: 'A geometric construction', alt: 'A right triangle joins A at zero zero, B at four zero, and C at zero three.', purpose: 'Inspect the perpendicular sides of a three-four-five triangle.',
      points: [{ id: 'a', label: 'A', x: 0, y: 0 }, { id: 'b', label: 'B', x: 4, y: 0 }, { id: 'c', label: 'C', x: 0, y: 3 }], segments: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }], circles: [] },
    { ...common, kind: 'function', title: 'A function curve', alt: 'The graph of x squared is a parabola with a minimum at zero.', purpose: 'Connect the expression x squared with its shape.', expression: 'x^2', domain: [-3, 3] },
    { ...common, kind: 'molecule', title: 'A molecular structure', alt: 'Ethanol has a two-carbon chain ending in an oxygen atom.', purpose: 'Read the connectivity represented by the source-supplied SMILES CCO.', smiles: 'CCO' },
    { ...common, kind: 'music', title: 'A short musical phrase', alt: 'Two bars of ascending quarter notes in C major.', purpose: 'Read the ascending C major scale on the staff.', key: 'C', meter: '4/4', length: '1/4', notes: 'C D E F | G A B c |' },
    { ...common, kind: 'animation', title: 'Equal distances in equal times', alt: 'A particle travels steadily along a line.', purpose: 'Relate elapsed time to distance at constant velocity.', caption: 'Equal distances in equal times.',
      width: 600, height: 260, duration: 6, loop: true, elements: [
        { id: 'track', type: 'line', x1: 80, y1: 130, x2: 520, y2: 130, stroke: 'muted' },
        { id: 'particle', type: 'circle', cx: 80, cy: 130, r: 16, fill: 'accent', stroke: 'none' },
        { id: 'label', type: 'text', x: 300, y: 55, text: 'Constant velocity', fontSize: 22 },
      ], tracks: [{ target: 'particle', property: 'cx', expression: '80+440*p' }] },
    { ...common, kind: 'image', title: 'Embedded image fixture', alt: 'A one pixel red fixture verifies embedded image loading.', purpose: 'Verify images travel inside course files.', attribution: 'Test fixture', data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==' },
  ];
  if (process.argv.includes('--extra-visuals')) visuals.push(...JSON.parse(await fs.readFile(process.argv[process.argv.indexOf('--extra-visuals') + 1], 'utf8')));
  const course = { title: 'Visual media gallery', format: 'integra-course', version: 2, id: 'visual-media-fixture', units: [{ title: 'Different ways to explain', items: [{ kind: 'lesson', title: 'Diverse visuals', steps: visuals.map(visual => ({ type: 'visual', visual })) }] }] };
  const file = path.join(base, 'visuals.integracourse'); await fs.writeFile(file, JSON.stringify(course));
  const engine = path.join(base, 'engine.sh'); await fs.writeFile(engine, `#!/bin/sh\nexec "${path.resolve(__dirname, '../.venv/bin/python')}" "${path.resolve(__dirname, '../runtime.py')}" "$@"\n`, { mode: 0o755 });
  let app;
  try {
    app = await launch('visuals', { vault, profile, engine, out, openGoals: true, demo: false, answers: { open: file } });
    await app.clickText('.cs .gh-new', 'Open a course file');
    assert.ok(await app.until("document.querySelector('.ch-title')?.textContent === 'Visual media gallery'"));
    await app.page.js("document.querySelector('.ch-go').click(); true");
    for (const [i, visual] of visuals.entries()) {
      assert.ok(await app.until(`document.querySelector('.cl:not([hidden]) .cv-title')?.textContent === ${JSON.stringify(visual.title)}`));
      if (visual.kind === 'diagram') assert.ok(await app.until("document.querySelector('.cl:not([hidden]) .cv-library')?.dataset.library === 'mermaid'", 20000), 'Mermaid renders its offline library layout');
      if (visual.kind === 'diagram') {
        if (i === 0 || visual.layout === 'state') assert.ok(await app.page.js(`(() => {
          const labels = [...document.querySelectorAll('.cl:not([hidden]) .edgeLabel text')];
          return labels.length === 2 && labels.every(text => {
            const plate = [...text.parentElement.children].find(n => n.localName === 'rect');
            const ink = text.getBBox(), b = plate.getBBox(), style = getComputedStyle(plate);
            const nodeStyle = getComputedStyle(document.querySelector('.cl:not([hidden]) .node rect'));
            return style.opacity === '1' && style.fillOpacity === '1' && style.fill === nodeStyle.fill
              && style.stroke === nodeStyle.stroke && style.rx === nodeStyle.rx
              && b.x <= ink.x - 3 && b.y <= ink.y - 2
              && b.x+b.width >= ink.x+ink.width+3 && b.y+b.height >= ink.y+ink.height+2;
          });
        })()`), 'opaque padded labels match node boxes and include descenders');
        await fs.writeFile(path.join(out, `${i + 1}-diagram.svg`), await app.page.js("document.querySelector('.cl:not([hidden]) .cv-library svg').outerHTML"));
        const geometry = await app.page.js(`(() => {
          const svg = document.querySelector('.cl:not([hidden]) .cv-library svg');
          const box = svg.getBoundingClientRect(), bounds = svg.getBBox(), v = svg.viewBox.baseVal;
          return { outer: svg.outerHTML.slice(0, 1000), viewBox: { x: v.x, y: v.y, width: v.width, height: v.height },
            drawing: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
            rect: { x: box.x, y: box.y, width: box.width, height: box.height } };
        })()`);
        await fs.writeFile(path.join(out, `${i + 1}-bounds.json`), JSON.stringify(geometry, null, 2));
      }
      if (visual.kind === 'diagram') {
        for (const zoom of [1, 1.5]) {
          await app.page.js(`document.querySelector('.cl:not([hidden]) .cl-card').style.width = '260px'; document.documentElement.style.zoom = '${zoom}'; true`);
          assert.ok(await app.until(`(() => {
            const svg = document.querySelector('.cl:not([hidden]) .cv-library svg');
            const v = svg.viewBox.baseVal, b = svg.getBBox(), r = svg.getBoundingClientRect(), p = svg.parentElement.getBoundingClientRect();
            return b.x >= v.x + 19 && b.y >= v.y + 19 && b.x+b.width <= v.x+v.width-19
              && b.y+b.height <= v.y+v.height-19 && r.left >= p.left && r.right <= p.right+1;
          })()`), 'diagram ink has safe bounds at a narrow width and zoom');
        }
        await app.page.js(`document.documentElement.style.zoom = ''; document.querySelector('.cl:not([hidden]) .cl-card').style.width = ''; true`);
      }
      if (visual.kind === 'formula') assert.ok(await app.until("!!document.querySelector('.cl:not([hidden]) .katex')"));
      if(visual.kind==='animation') {
        assert.ok(await app.until("document.querySelector('.cl:not([hidden]) .cv-animation')?.dataset.ready === 'true'"));
        assert.ok(await app.page.js("document.querySelector('.cl:not([hidden]) .cv-animation').dataset.playing === 'false'"),'animations start paused');
        const before=await app.page.js("document.querySelector('.cl:not([hidden]) .cv-animation svg').outerHTML");
        await app.page.js("(()=>{const s=document.querySelector('.cl:not([hidden]) .cv-animation input');s.value='500';s.dispatchEvent(new Event('input'));return true;})()");
        assert.notEqual(await app.page.js("document.querySelector('.cl:not([hidden]) .cv-animation svg').outerHTML"),before,'scrubbing changes the custom scene');
        await app.clickText('.cl:not([hidden]) .cv-animation button','Play');
        assert.ok(await app.until("Number(document.querySelector('.cl:not([hidden]) .cv-animation input').value)>510"),'motion advances without AI');
        await app.clickText('.cl:not([hidden]) .cv-animation button','Pause');
        await app.clickText('.cl:not([hidden]) .cv-animation button','Restart');
        assert.equal(await app.page.js("document.querySelector('.cl:not([hidden]) .cv-animation input').value"),'0');
        await app.page.js("window.__previousAnimation=document.querySelector('.cl:not([hidden]) .cv-animation'); true");
      }
      if (['geometry', 'function', 'molecule', 'music'].includes(visual.kind)) {
        const library = ['geometry', 'function'].includes(visual.kind) ? 'jsxgraph' : visual.kind === 'molecule' ? 'smiles-drawer' : 'abcjs';
        assert.ok(await app.until(`document.querySelector('.cl:not([hidden]) .cv-specialist')?.dataset.library === '${library}'`, 20000), `${library} renders offline without a fallback`);
        if (visual.kind !== 'music') assert.ok(await app.page.js(`(() => {
          const svg = document.querySelector('.cl:not([hidden]) .cv-specialist svg'), v = svg.viewBox.baseVal, root = svg.getScreenCTM();
          return [...svg.querySelectorAll('text')].filter(t => !t.closest('defs,mask')).every(t => {
            const b=t.getBBox(), m=root.inverse().multiply(t.getScreenCTM());
            return [[b.x,b.y],[b.x+b.width,b.y+b.height]].every(([x,y]) => {
              const p=new DOMPoint(x,y).matrixTransform(m); return p.x>=v.x+10 && p.y>=v.y+10 && p.x<=v.x+v.width-10 && p.y<=v.y+v.height-10;
            });
          });
        })()`), 'all specialist glyphs, including edge ticks, fit within the padded viewport');
      }
      if (visual.kind === 'image') assert.ok(await app.until("document.querySelector('.cl:not([hidden]) .cv-image')?.naturalWidth > 0"));
      if (visual.kind === 'diagram' || ['geometry', 'function', 'molecule', 'music'].includes(visual.kind)) {
        await fs.writeFile(path.join(out, `${i + 1}-render.svg`), await app.page.js("document.querySelector('.cl:not([hidden]) .cv-specialist svg, .cl:not([hidden]) .cv-library svg').outerHTML"));
      }
      await app.shot(`${i + 1}-${visual.kind}`);
      if (visual.kind === 'diagram' || ['geometry', 'function', 'molecule', 'music'].includes(visual.kind)) {
        const bounds = await app.page.js(`(() => { const r = document.querySelector('.cl:not([hidden]) .cv-specialist, .cl:not([hidden]) .cv-library').getBoundingClientRect(); return { x:r.x, y:r.y, width:r.width, height:r.height, scale:1 }; })()`);
        const shot = await app.page.send('Page.captureScreenshot', { format:'png', clip:bounds });
        await fs.writeFile(path.join(out, `${i + 1}-component.png`), Buffer.from(shot.data, 'base64'));
      }
      if (i === 0) {
        const clip = await app.page.js(`(() => { const r = document.querySelector('.cl:not([hidden]) .cv-library').getBoundingClientRect(); return { x:r.x, y:r.y, width:r.width, height:r.height, scale:1 }; })()`);
        const { data } = await app.page.send('Page.captureScreenshot', { format:'png', clip });
        await fs.writeFile(path.join(out, 'corrected-diagram.png'), Buffer.from(data, 'base64'));
        const labelClip = await app.page.js(`(() => { const r = document.querySelector('.cl:not([hidden]) .edgeLabel').getBoundingClientRect(); return { x:r.x-8, y:r.y-8, width:r.width+16, height:r.height+16, scale:2 }; })()`);
        const labelShot = await app.page.send('Page.captureScreenshot', { format:'png', clip:labelClip });
        await fs.writeFile(path.join(out, 'corrected-label.png'), Buffer.from(labelShot.data, 'base64'));
        const paperInk = await app.page.js("getComputedStyle(document.querySelector('.cl:not([hidden]) .edgeLabel text')).fill");
        await app.page.js("document.documentElement.dataset.palette = 'dark'; true");
        assert.ok(await app.page.js(`(() => {
          const text = document.querySelector('.cl:not([hidden]) .edgeLabel text');
          const plate = text.parentElement.querySelector('rect'), node = document.querySelector('.cl:not([hidden]) .node rect');
          return getComputedStyle(text).fontFamily.includes('Lora') && getComputedStyle(text).fill !== ${JSON.stringify(paperInk)}
            && getComputedStyle(plate).fill === getComputedStyle(node).fill;
        })()`), 'Integra font and live dark palette apply to diagram labels and boxes');
        await app.shot('integra-dark-diagram');
        const darkShot = await app.page.send('Page.captureScreenshot', { format:'png', clip });
        await fs.writeFile(path.join(out, 'integra-dark-diagram.png'), Buffer.from(darkShot.data, 'base64'));
        await app.page.js("document.documentElement.dataset.palette = 'paper'; true");
      }
      if (i < visuals.length - 1) await app.clickText('.cl:not([hidden]) .cl-go', 'Continue');
      if(visual.kind==='animation' && i<visuals.length-1) assert.ok(await app.page.js("!window.__previousAnimation.isConnected && window.__previousAnimation.dataset.playing==='false'"),'leaving the scene releases playback');
    }
    assert.deepEqual(app.errors(), []);
    console.log(`PASS: ${visuals.length} offline visuals, including Mermaid and KaTeX, no renderer errors`);
  } finally {
    app?.page?.close(); app?.main?.close(); try { process.kill(-app.child.pid); } catch { /* gone */ }
    await fs.rm(base, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
