'use strict';
const path = require('node:path');
const Y = require('yjs');
const { DocStore } = require('./store');
const { VaultDocs } = require('./docs');
const { Roster } = require('./roster');
const { StateEvidence } = require('./evidence');
const { scan, readText, readBytes, setAside, sha } = require('./folder');
const { pathKey, BLOB_MAX } = require('./paths');
const { documentState } = require('./documentState');
const { writePrivateJson, readPrivateJson } = require('./privateFile');
const { replayEvidence } = require('./replayEvidence');

const { writeRecovery: recover } = require('./recoveryWrite');

/** Force the accepted generation onto disk before its watcher can import stale edits.
 * Both unloaded disk changes and live edits from the superseded generation are saved
 * outside the shared folder.
 *
 * Nothing in the folder is removed here. A file the generation does not list is left exactly
 * where it is: the bridge then shares it if it may, or names it in the Share panel with the
 * reason it is not shared. (This step once trashed such files, on the theory that they were
 * stale imports; when an import had stopped early, that was most of a vault.) */
async function materialize(runtime, docs, store, previous, current, resume) {
  const shared = runtime.shared;
  const directoryContext = { vault: shared.vault, docs, onDisk: new Map(), localDir: path.join(shared.dataDir, shared.id), guard: current };
  const directoryProblems = new Map();
  const heldDirectories = await require('./directorySpelling').recoverDirectories(directoryContext, directoryProblems); current();
  const disk = await scan(shared.vault); current();
  const layout = docs.layout();
  const problems = await require('./materializeLayout').materializeLayout(shared, docs, store, previous, disk, current, directoryProblems, heldDirectories); current();
  for (const [id, rel] of layout) {
    const entry = docs.entry(id); current();
    if (problems.has(id)) continue;
    try {
      if (resume && runtime.contentAllowed(id)) continue;
      if (entry.kind !== 'text') {
        const file = disk.get(rel);
        if (!file || file.size > BLOB_MAX) continue; // grown past sharing: left as this computer's own
        const bytes = await readBytes(shared.vault, rel); current();
        if (sha(bytes) === entry.hash) store.setSynced(id, { path: rel, hash: entry.hash, mtime: file.mtimeMs, size: file.size });
        // A copy here that differs from the generation's is set aside in the folder, as it is, beside
        // the shared one the bridge then fetches — never removed, never only in a hidden folder.
        else { await setAside(shared.vault, rel, { guard: current }); current(); store.setSynced(id, null); }
        continue;
      }
      const doc = await docs.text(id); current();
      const body = doc.getText('body').toString();
      const old = previous?.entry(id)?.kind === 'text' ? await previous.text(id) : null; current();
      if (old && old.getText('body').toString() !== body) {
        await recover(shared, rel, old.getText('body').toString(), 'Live edits from an older permission generation'); current();
      }
      // Edited since this generation put its text here (an earlier attempt at it, or just now): an edit made
      // under the current permissions, not an older generation's. Left in the folder for the bridge, which
      // merges it, or keeps it aside if the file is read only. Taken as an older edit, it was moved out to
      // rejected-edits and overwritten — and an edit landing as the note was placed failed the activation.
      const sv = documentState(doc);
      const leave = () => store.setSynced(id, { path: rel, hash: sha(body), mtime: 0, size: 0, sv });
      const placed = store.synced(id)?.hash === sha(body);
      let content = await readText(shared.vault, rel); current();
      if (placed && content !== null && content !== body) { leave(); continue; }
      if (content !== null && content !== body) { await recover(shared, rel, content, 'Outside edits from an older permission generation'); current(); }
      let edited = false;
      if (content !== body) {
        for (let attempt = 0; attempt < 3; attempt++) {
          content = await readText(shared.vault, rel); current();
          if (content !== null && content !== body) { await recover(shared, rel, content, 'File changed while applying permissions'); current(); }
          const ok = content === null
            ? await shared.vault.create(rel, body, { guard: current }).then(() => true, e => {
              if (/already exists/.test(e.message)) return false;
              if (/changed while reading/.test(e.message)) return 'edited'; // placed, then edited before it was read back
              throw e;
            })
            : (await shared.vault.write(rel, body, { guard: current })).ok;
          current(); if (ok === 'edited') { edited = true; break; } if (ok) break;
          if (attempt === 2) throw new Error('A shared file keeps changing while applying permissions');
        }
      }
      if (edited) { leave(); continue; }
      // The stat the vault took with this text (its write or read), as the bridge agrees. A stat taken
      // afterwards could be an outside edit's that landed meanwhile: recorded with this text's hash, every
      // later sweep took the edit as agreed and it never synced (slow disks, after a permission change).
      // With no matching snapshot nothing is recorded, so the next sweep compares the file's contents.
      const snapshot = shared.vault.snapshots.get(rel), stat = snapshot?.content === body ? snapshot : null;
      store.setSynced(id, { path: rel, hash: sha(body), mtime: stat?.mtimeMs ?? 0, size: stat?.size ?? 0, sv });
    } catch (error) {
      current(); problems.set(id, { path: rel, reason: String(error.message || error) });
    }
  }
  await require('./directorySpelling').spellDirectories({ ...directoryContext, onDisk: new Map(Object.entries(store.manifest.synced).filter(([, r]) => r?.path).map(([id, r]) => [id, r.path])) }, problems); current();
  store.materializationProblems = problems;
}

const { openNote } = require('./checkpointSeal');

async function openGeneration(runtime, hash) {
  const shared = runtime.shared, cut = shared.permissions.cut;
  const current = () => runtime.assertCurrent(hash);
  const refs = [cut.index, ...Object.values(cut.docs)];
  for (const ref of refs) {
    const bytes = await runtime.base(ref.hash); current();
    if (bytes.length !== ref.size || bytes.length > (shared.docLimit || 32 * 1024 * 1024)) throw new Error('Permission checkpoint exceeds its document limit');
  }
  const dir = path.join(shared.dataDir, shared.id, 'generations', hash);
  const resume = (await readPrivateJson(path.join(dir, 'activated.json'), 'permission generation')).hash === hash; current();
  let docs = null; // the baseline of an area's note is sealed: it opens against this generation's index (read first)
  const store = await new DocStore(dir, { docLimit: shared.docLimit,
    baseline: async id => {
      const bytes = await runtime.checkpoints.get((id === 'index' ? cut.index : cut.docs[id])?.hash).catch(e => { if (!cut.docs[id] && id !== 'index') return null; throw e; });
      return bytes && id !== 'index' ? openNote(shared, docs, id, bytes) : bytes;
    },
  }).open(); current();
  docs = await new VaultDocs({ store, vaultId: shared.id }).open();
  docs.pathSeal = require('./areaTransport').pathSealFor({ get permissions() { return shared.permissions; }, get docs() { return docs; }, device: shared.device });
  store.sealer = require('./logSeal').logSealer({ permissions: () => shared.permissions, pathSeal: () => docs.pathSeal, locked: () => require('./sealedServing').engaged(shared) });
  const evidence = await new StateEvidence(path.join(dir, 'evidence')).open(); current();
  try {
    await replayEvidence(shared, docs, evidence, current);
    for (const id of [...store.lost]) if (docs.entry(id)?.kind === 'text' && !require('./sealedServing').relayOnly(shared, id)) { await docs.text(id); current(); }
  }
  catch (e) { await docs.close(); await evidence.close(); throw e; }
  return { docs, store, evidence, current, resume, dir };
}

async function activate(runtime, hash) {
  const shared = runtime.shared, next = await openGeneration(runtime, hash);
  let installed = false;
  try {
    await shared.bridge?.stop({ flush: false }); next.current();
    await runtime.work(() => {}); next.current();
    const previous = shared.docs;
    const relay = require('./sealedServing').engaged(shared); // locked: nothing is placed in the folder, the bridge stays down
    if (!relay) { await materialize(runtime, next.docs, next.store, previous, next.current, next.resume); next.current(); }
    await shared.roster.close(); next.current();
    const roster = await new Roster({ onLearn: () => shared.retryAnnounce(), grantSet: shared.grantSet, docs: next.docs, vaultId: shared.id, adminPublicKey: shared.adminPublicKey,
      dir: path.join(shared.dataDir, shared.id), onProblem: e => shared.emit('problem', e) }).open();
    if (shared.rotation) roster.revoke(shared.rotation.record);
    const oldEvidence = runtime.evidence;
    runtime.evidence = next.evidence;
    shared.store = next.store; shared.docs = next.docs; shared.roster = roster;
    shared.blobWants.clear();
    runtime.resetIndex();
    shared.bindDocuments(); installed = true;
    await previous.close(); await oldEvidence?.close(); next.current();
    if (!relay) {
      shared.makeBridge(runtime.bridgePermissions(), (rel, bytes, reason) => recover(shared, rel, bytes, reason));
      runtime.startingBridge = true;
      try { await shared.bridge.start(); next.current(); }
      finally { runtime.startingBridge = false; }
    }
    shared.permissions.ready = true; shared.permissions.busy = false;
    runtime.flushBootUpdates();
    runtime.activeHash = hash;
    if (!relay) { await require('./localDrafts').replayDrafts(shared); next.current(); }
    shared.emit('permission');
    for (const peer of shared.peers) {
      peer.pending.clear(); peer.wanted.clear(); peer.incoming.clear(); peer.sendPolicy();
      peer.baseAvailable().catch(e => peer.close(e.message));
    }
    if (runtime.alias) shared.announce(runtime.alias.name, runtime.alias.color);
    if (!relay) { await writePrivateJson(path.join(next.dir, 'activated.json'), { hash }); next.current(); } // a locked run placed nothing: unlocking places it
  } catch (e) {
    if (!installed) { await next.docs.close(); await next.evidence.close(); }
    throw e;
  }
}

module.exports = { activate, recover };
