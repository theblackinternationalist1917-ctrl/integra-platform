#!/usr/bin/env node
'use strict';
/*
 * Integra GUI, live: the real app, the real engine, a real model, on a COPY of a real vault.
 *
 *   with_keys.py node bench/gui_live.js --vault "<vault>" --label <name> [--compaction]
 *
 * Every request is typed into the assistant panel and every edit is accepted by clicking the
 * card's own button, as a person would. Checks read the copied files from disk. The source
 * vault is only read (its .md files are copied); nothing is written to it.
 *
 * Needs: INTEGRA_ENGINE (the packaged engine), DEEPSEEK_API_KEY in the environment (never
 * printed or written), INTEGRA_VERIFIER_DIR for the built-in verifier model.
 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

const GUI = '/Users/anonymous/Documents/Integra GUI';
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const SOURCE = arg('--vault'), LABEL = arg('--label') || 'gui-live', COMPACTION = process.argv.includes('--compaction');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const TRANSCRIPTIONS = 'Hermes Output/Transcriptions';
const PROSTITUTION = `${TRANSCRIPTIONS}/International Communist Party - The Struggle Against Prostitution - 1921.md`;
const RUSSIA = `${TRANSCRIPTIONS}/International Communist Party - The Economic and Social Structure of Russia Today - 1955.md`;

async function copyVault(from, to) {
  // Markdown and folders only; dot-folders (app state) and binaries are left behind.
  await fsp.cp(from, to, { recursive: true, filter: src => {
    const base = path.basename(src);
    if (base.startsWith('.')) return false;
    return fs.statSync(src).isDirectory() || src.endsWith('.md');
  } });
}

// One word deep in a long note, misspelled: the edit must change exactly that and nothing else.
function plantTypo(file) {
  const text = fs.readFileSync(file, 'utf8'); const lines = text.split('\n');
  const words = text.match(/\b[a-z]{9,}\b/g); const counts = {};
  for (const w of words) counts[w] = (counts[w] || 0) + 1;
  for (let i = Math.floor(lines.length * 0.7); i < lines.length; i++) {
    const word = (lines[i].match(/\b[a-z]{9,}\b/g) || []).find(w => counts[w] === 1);
    if (!word) continue;
    const typo = word.slice(0, 3) + word[4] + word[3] + word.slice(5);
    fs.writeFileSync(file, text.replace(word, typo));
    return { original: text, word, typo, line: i + 1 };
  }
  throw new Error('no unique long word to misspell');
}

// Size and modification time of every note in the source vault: it must end the run as it began.
function fingerprint(root) {
  const out = [];
  const walk = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p); else if (p.endsWith('.md')) { const st = fs.statSync(p); out.push(`${p}:${st.size}:${st.mtimeMs}`); }
  } };
  walk(root); return out.sort().join('\n');
}

const frontmatter = text => text.split('\n---')[0];
const body = text => text.slice(frontmatter(text).length);

(async () => {
  if (!SOURCE || !process.env.INTEGRA_ENGINE || !process.env.DEEPSEEK_API_KEY) throw new Error('Set --vault, INTEGRA_ENGINE and DEEPSEEK_API_KEY');
  const before = fingerprint(SOURCE);
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'integra-gui-live-'));
  const vault = path.join(scratch, 'vault');
  await copyVault(SOURCE, vault);
  const typo = plantTypo(path.join(vault, PROSTITUTION));
  const now = f => { try { return fs.readFileSync(path.join(vault, f), 'utf8'); } catch { return null; } };
  const profile = path.join(scratch, 'profile'); await fsp.mkdir(profile);
  const assistant = { provider: 'openai-compatible', base_url: 'https://api.deepseek.com/v1', key_env: 'DEEPSEEK_API_KEY',
    model: 'deepseek-flash', verifier: 'local', ...(COMPACTION ? { max_input_chars: 60000 } : {}) };
  await fsp.writeFile(path.join(profile, 'state.json'), JSON.stringify({ recentVaults: [], prefs: { assistant } }));
  // The engine never touches the login keychain here.
  const keychain = path.join(scratch, 'live.keychain-db');
  execFileSync('/usr/bin/security', ['create-keychain', '-p', 'live', keychain]);
  execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'live', keychain]);
  const server = net.createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port; await new Promise(r => server.close(r));
  const child = spawn(path.join(GUI, 'node_modules/.bin/electron'), ['.', '--vault', vault, '--user-data-dir=' + profile,
    '--remote-debugging-port=' + port], { cwd: GUI, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, INTEGRA_KEYCHAIN: keychain } });
  let output = ''; child.stdout.on('data', d => { output += d; }); child.stderr.on('data', d => { output += d; });
  const rows = []; let socket;
  try {
    let target;
    for (let n = 0; n < 150 && !target; n++) {
      await delay(100);
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.type === 'page'); } catch { /* launching */ }
    }
    if (!target) throw new Error('renderer never appeared');
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let seq = 0; const pending = new Map();
    socket.onmessage = e => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
    const evaluate = async expression => {
      const id = ++seq; const result = new Promise(r => pending.set(id, r));
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      const response = await result;
      if (response.result?.exceptionDetails) throw new Error(JSON.stringify(response.result.exceptionDetails).slice(0, 500));
      return response.result?.result?.value;
    };
    for (let n = 0; n < 150 && !(await evaluate("!!document.querySelector('#prompt')")); n++) await delay(100);
    await evaluate(`window.__events = []; window.integra.assistant.onEvent(e => window.__events.push({ ...e, t: performance.now() })); true`);

    async function ask(id, message, check, { mode } = {}) {
      if (mode) await evaluate(`(() => { const s = document.querySelector('.assistant-controls select'); s.value = ${JSON.stringify(mode)}; s.dispatchEvent(new Event('change')); })()`);
      // A person clicks into the box and types for a few seconds before sending: 1.5 s here.
      await evaluate("document.querySelector('#prompt').focus()"); await delay(1500);
      const start = await evaluate(`(() => { const t = performance.now(); window.__start = t; window.__events = [];
        const p = document.querySelector('#prompt'); p.value = ${JSON.stringify(message)};
        p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return t; })()`);
      let done = false, approvals = 0;
      for (let n = 0; n < 1800 && !done; n++) {         // up to 3 minutes
        await delay(100);
        // Commands in the sandbox ask first; this run approves them, as the person at the keyboard would.
        approvals += await evaluate(`(() => { const b = Array.from(document.querySelectorAll('button')).filter(x => x.textContent === 'Approve once'); b.forEach(x => x.click()); return b.length; })()`);
        done = await evaluate(`window.__events.some(e => e.type === 'done')`);
      }
      await delay(400);
      // Accept every proposal through its card, once the turn has released it.
      const accepted = await evaluate(`(async () => { let n = 0;
        for (const b of Array.from(document.querySelectorAll('button')).filter(x => x.textContent === 'Accept change' && !x.disabled)) { b.click(); n++; await new Promise(r => setTimeout(r, 700)); }
        return n; })()`);
      const events = await evaluate('window.__events');
      const t = type => events.find(e => e.type === type)?.t;
      const answer = events.filter(e => e.type === 'answer').pop();
      const reasoning = events.filter(e => e.type === 'accounting' && e.source === 'reasoning');
      const started = events.filter(e => e.type === 'tool' && e.status === 'started');
      // tool calls that ran side by side: started together before any of them finished
      let batch = 0, widest = 0;
      for (const e of events) { if (e.type === 'tool' && e.status === 'started') widest = Math.max(widest, ++batch); if (e.type === 'tool' && e.status === 'finished') batch = 0; }
      const chat = await evaluate("document.querySelector('#chat').innerText");
      const answerDom = await evaluate(`(() => { const all = document.querySelectorAll('#chat .msg[data-from=assistant]'); const el = all[all.length - 1];
        return el ? { cites: el.querySelectorAll('.cite').length, sources: el.querySelectorAll('.sources button, .sources a').length } : null; })()`);
      let ok = false, why = '';
      try { ok = Boolean(await check({ answer: answer?.text || '', supported: answer?.supported, events, now })); } catch (e) { why = e.message; }
      const row = { task: id, ok, supported: answer?.supported ?? null, check: answer?.check ?? null,
        model_start_s: (() => { const e = events.find(x => x.type === 'progress' && x.message === 'Reasoning'); return e ? +((e.t - start) / 1000).toFixed(2) : null; })(),
        first_text_s: t('answer_delta') ? +((t('answer_delta') - start) / 1000).toFixed(2) : null,
        answer_s: t('answer') ? +((t('answer') - start) / 1000).toFixed(2) : null,
        model_calls: reasoning.length, input_tokens: reasoning.reduce((a, e) => a + (e.input_tokens || 0), 0),
        cached_tokens: reasoning.reduce((a, e) => a + (e.cached_input_tokens || 0), 0),
        output_tokens: reasoning.reduce((a, e) => a + (e.output_tokens || 0), 0),
        tools: started.map(e => e.name), widest_parallel_step: widest, approvals, accepted,
        drafts: events.filter(e => e.type === 'answer_delta').length, resets: events.filter(e => e.type === 'answer_reset').map(e => e.reason),
        compactions: events.filter(e => e.action === 'compact_context').length,
        withdrawn: events.filter(e => e.type === 'proposal_withdrawn').length,
        raw_ids_on_screen: /\[e[0-9a-f]{6,}/.test(chat), answer_dom: answerDom,
        errors: events.filter(e => e.type === 'error').map(e => e.message), why, answer: (answer?.text || '').slice(0, 400),
        // each draft the model wrote (the streamed text between resets) and what the checker scored it
        drafts_text: events.reduce((acc, e) => { if (e.type === 'answer_delta') acc[acc.length - 1] += e.text;
          if (e.type === 'answer_reset') acc.push(''); return acc; }, ['']).filter(Boolean),
        support: events.filter(e => e.type === 'decision' && e.event === 'answer_support').map(e => e.recommendation),
        // when each step happened, for the ones that are not streamed text
        timeline: events.filter(e => e.type !== 'answer_delta').map(e => [e.type === 'progress' ? e.message : e.type === 'tool' ? `${e.name} ${e.status}` : e.type === 'decision' ? e.event : e.type === 'action' ? e.action : e.type, +((e.t - start) / 1000).toFixed(2)]) };
      rows.push(row);
      console.log(JSON.stringify({ ...row, answer: undefined, timeline: undefined, drafts_text: undefined, support: undefined }));
      return row;
    }

    if (!COMPACTION) {
      // A greeting: answered, never refused (it once failed verification after citing notes).
      await ask('greeting', 'hi', ({ answer, supported }) => supported && answer.length > 0);
      await ask('template-lookup', 'According to my library template, when do I fill in author and when organization?',
        ({ answer, supported }) => supported && /person/i.test(answer) && /(collective|journal|party)/i.test(answer));
      await ask('article-question', 'What does the 1921 text on the struggle against prostitution say about Kollontai?',
        ({ answer, supported }) => supported && /kollontai/i.test(answer));
      await ask('follow-up', 'Where was it first published?', ({ answer, supported }) => supported && /rassegna/i.test(answer));
      await ask('typo-long-note', `In the note "The Struggle Against Prostitution", fix the typo "${typo.typo}".`,
        ({ now }) => now(PROSTITUTION) === typo.original);
      await ask('fill-summary', 'In that same note, fill in the empty summary property with one neutral sentence about the text.',
        ({ now }) => { const after = now(PROSTITUTION), fm = frontmatter(after);
          return body(after) === body(typo.original) && /^summary: *\S.{20,}/m.test(fm)
            && fm.replace(/^summary:.*$/m, '') === frontmatter(typo.original).replace(/^summary:.*$/m, ''); });
      await ask('create-note', 'Create a note at Workbench/Kollontai.md with one sentence on what the 1921 prostitution text says about Kollontai, and a [[wikilink]] to that note.',
        ({ now }) => { const n = now('Workbench/Kollontai.md');
          return n && /kollontai/i.test(n) && /\[\[(Hermes Output\/Transcriptions\/)?International Communist Party - The Struggle Against Prostitution - 1921(\.md)?(\|[^\]]*)?\]\]/.test(n); });
      await ask('parallel-reads', 'Compare how "The Struggle Against Prostitution" (1921) and "For the Constitution of Workers’ Councils in Italy" (1920) open. Read both.',
        ({ answer, supported }) => supported && /council/i.test(answer) && /prostitution/i.test(answer));
      const counts = fs.readdirSync(path.join(vault, TRANSCRIPTIONS)).map(f => [f, fs.readFileSync(path.join(vault, TRANSCRIPTIONS, f), 'utf8').split(/\s+/).filter(Boolean).length]);
      const longest = counts.sort((a, b) => b[1] - a[1])[0];
      await ask('shell-big-output', `Using the shell, print the word count of every file in "${TRANSCRIPTIONS}", then tell me which transcription is the longest and roughly how many words it has.`,
        ({ answer }) => /economic and social structure of russia/i.test(answer)
          && (answer.replace(/[, ]/g, '').match(/\d{4,6}/g) || []).some(n => Math.abs(+n - longest[1]) / longest[1] < 0.03),
        { mode: 'sandbox' });
    } else {
      const headings = (now(RUSSIA).match(/^#{2,3} .+$/gm) || []).map(h => h.replace(/^#+ /, '').trim()).slice(1);
      await ask('compaction-long-read', 'Read "The Economic and Social Structure of Russia Today" (1955) from start to finish, reading every part of it, and list all of its section headings.',
        ({ answer, events }) => !events.some(e => e.type === 'error' && /Context budget/.test(e.message))
          && headings.filter(h => answer.toLowerCase().includes(h.toLowerCase().slice(0, 25))).length >= 0.6 * headings.length);
    }
    if (fingerprint(SOURCE) !== before) throw new Error('THE SOURCE VAULT CHANGED during the run');
    console.log('source vault unchanged: ' + before.split('\n').length + ' notes, same sizes and times');
  } finally {
    socket?.close(); try { process.kill(-child.pid, 'SIGTERM'); } catch { /* stopped */ } await delay(500);
    try { execFileSync('/usr/bin/security', ['delete-keychain', keychain]); } catch { /* gone */ }
    await fsp.rm(scratch, { recursive: true, force: true });
    const out = path.join(__dirname, 'results', `gui-${LABEL}.jsonl`);
    fs.writeFileSync(out, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    if (/Uncaught Exception|UnhandledPromiseRejection|Object has been destroyed/.test(output)) console.log('APP ERRORS:\n' + output.slice(-2000));
    const sum = k => rows.reduce((a, r) => a + (r[k] || 0), 0);
    console.log(`\n${rows.filter(r => r.ok).length}/${rows.length} ok · model calls ${sum('model_calls')} · input ${sum('input_tokens')} (cached ${sum('cached_tokens')}) · output ${sum('output_tokens')}`);
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
