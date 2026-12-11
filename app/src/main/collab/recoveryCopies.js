'use strict';
// Device-signed, privately retained recovery copies. Only the creator can request or select them.
// Choosing content authorizes a fresh checkpoint; it never imports the copy's membership or keys.
const fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto');
const Y = require('yjs');
const keys = require('./keys');
const { readCut } = require('./permissions');
const { captureCheckpoint } = require('./checkpoints');
const { scan, readText } = require('./folder');
const { cleanPath, kindOf, pathKey } = require('./paths');
const { readPrivateJson, writePrivateJson, serialQueue } = require('./privateFile');
const recovery = require('./discontinuity');
const { sealNote } = require('./checkpointSeal');
const HASH = /^[0-9a-f]{64}$/, LIMIT = 4 * 1024 * 1024;
const controls = ['devices', 'members', 'faces', 'groups', 'groupKeys'];
const body = r => Buffer.from(JSON.stringify(['integra/recovery-copy/v1', r.vault, r.incident, r.device,
  r.cred, r.epoch, r.cont, r.at, r.alias, r.cut.index, Object.entries(r.cut.docs).sort(([a],[b])=>a.localeCompare(b)), r.changed, r.counts]));
const idFor = r => crypto.createHash('sha256').update(body(r)).update(r.sig).digest('hex');
const dir = (s, incident) => { if (!recovery.INCIDENT.test(incident)) throw new Error('Invalid recovery incident'); return path.join(recovery.recoveryDir(s), incident, 'copies'); };
const rememberBases = (s, cut) => { s.copyBases ||= new Set(); for (const ref of [cut.index,...Object.values(cut.docs)]) s.copyBases.add(ref.hash); };
function verify(s, r) {
  const fields=['v','vault','incident','device','cred','epoch','cont','at','alias','cut','changed','counts','sig'];
  if (!r || Object.keys(r).length!==fields.length || !fields.every(k=>Object.hasOwn(r,k)) || r.v !== 1 || r.vault !== s.id || !recovery.INCIDENT.test(r.incident) || !HASH.test(r.device)
    || !Number.isSafeInteger(r.at) || typeof r.alias !== 'string' || r.alias.length > 40
    || !Number.isSafeInteger(r.epoch) || r.epoch !== s.epoch || !Number.isSafeInteger(r.cont) || r.cont !== s.continuation
    || !Number.isSafeInteger(r.changed) || r.changed < 0 || r.changed > 10000
    || !r.counts || Object.keys(r.counts).length!==4 || !['notes','chat','comments','boards'].every(k=>Object.hasOwn(r.counts,k)) || Object.values(r.counts).some(n => !Number.isSafeInteger(n) || n < 0 || n > 100000)
    || Buffer.byteLength(JSON.stringify(r)) > LIMIT) throw new Error('Invalid recovery copy');
  readCut(r.cut);
  const admitted = s.admit(Buffer.from(r.device,'hex'),r.cred);
  if (!admitted || admitted.revoked || typeof r.sig !== 'string' || !/^[0-9a-f]{128}$/.test(r.sig)
    || !keys.verify(Buffer.from(r.sig,'hex'),body(r),Buffer.from(r.device,'hex'))) throw new Error('Recovery copy signature does not verify');
  return r;
}
async function save(s, r) {
  verify(s,r); const id = idFor(r); await writePrivateJson(path.join(dir(s,r.incident),`${id}.json`),r,LIMIT);
  s.recoveryCopies ||= new Map(); s.recoveryCopies.set(id,r); rememberBases(s,r.cut); return id;
}
async function load(s, incident) {
  const names = await fs.readdir(dir(s,incident)).catch(e=>{if(e.code==='ENOENT')return[];throw e;});
  s.recoveryCopies ||= new Map();
  for (const name of names.filter(n=>/^[0-9a-f]{64}\.json$/.test(n)).slice(0,64)) {
    const r = await readPrivateJson(path.join(dir(s,incident),name),'recovery copy',LIMIT);
    // Historic copies stay on disk; only the current generation is a selectable continuation.
    try { verify(s,r); if(r.incident===incident) { s.recoveryCopies.set(idFor(r),r); rememberBases(s,r.cut); } } catch { /* retained, never selected */ }
  }
  const rows=[...s.recoveryCopies].filter(([,r])=>r.incident===incident && r.cont===s.continuation && r.epoch===s.epoch);
  for(const [id,r] of rows) if(r.device!==s.device.publicKey.toString('hex')) transfer(s,id,r);
  return rows;
}
async function capture(s, incident) {
  s.copyCapture ||= serialQueue();
  return s.copyCapture(async()=>{
    const cached=[...(s.recoveryCopies?.values()||[])].find(r=>r.incident===incident&&r.device===s.device.publicKey.toString('hex')&&r.cont===s.continuation&&r.epoch===s.epoch);
    if(cached)return cached;
    const epoch=s.epoch,cont=s.continuation,docs=s.docs;
    const check=()=>{if(s.stopping||s.disabled||s.epoch!==epoch||s.continuation!==cont||s.docs!==docs)throw new Error('The recovery copy changed; try again');};
    const cut=await captureCheckpoint(docs,s.runtime.checkpoints,check,s); check();
    const index=new Y.Doc(); let changed=0;
    try {
      Y.applyUpdate(index,await s.runtime.checkpoints.get(cut.index.hash)); check();
      const paths=docs.byPath(), disk=await scan(s.vault); check();
      for(const [rel,file] of disk) {
        if(kindOf(rel)!=='text'||!cleanPath(rel)||file.size>(s.docLimit||32*1024*1024))continue;
        let text=await readText(s.vault,rel);check();if(text===null)continue;
        let id=paths.get(pathKey(rel));
        if(!id) {id=crypto.randomBytes(16).toString('hex');{const rec={path:rel,pathVersion:2,kind:'text',deleted:false};index.getMap('files').set(id,docs.pathSeal?docs.stored(id,rec):rec);}changed++;}
        else { const old=await docs.text(id);check();const accepted=old.getText('body').toString();
          if(accepted!==text){const diskHash=crypto.createHash('sha256').update(text).digest('hex');if(s.store.synced(id)?.hash===diskHash)text=accepted;else changed++;} }
        const note=new Y.Doc();try{note.getText('body').insert(0,text);cut.docs[id]=await s.runtime.checkpoints.put(sealNote(s,docs,id,Y.encodeStateAsUpdate(note),rel));check();}finally{note.destroy();}
      }
      cut.index=await s.runtime.checkpoints.put(Y.encodeStateAsUpdate(index));check();
      const r={v:1,vault:s.id,incident,device:s.device.publicKey.toString('hex'),cred:s.credential,
        epoch,cont,at:Date.now(),alias:keys.cleanName(s.runtime.alias?.name||s.members().find(m=>m.you)?.alias||'Member',40),cut,changed,
        counts:{notes:Object.keys(cut.docs).length,chat:index.getMap('chat').size,comments:index.getMap('comments').size,boards:index.getMap('plans').size},sig:''};
      r.sig=keys.sign(body(r),s.device.secretKey).toString('hex');await save(s,r);return r;
    } finally {index.destroy();}
  });
}
async function request(peer, incident, send) {
  if(!peer.admission?.creator || peer.device!==peer.shared.permissions?.roles?.creator || !recovery.INCIDENT.test(incident))throw new Error('Only the creator can request recovery copies');
  const s=peer.shared;
  if(!s.continuity().verified && !s.recoveryHeld && s.incident?.state!=='open') return;
  if(peer.copyServing)return;
  peer.copyServing=true;
  try { const r=await capture(s,incident);if(!peer.closed)send('RECOVERY_COPY',{},Buffer.from(JSON.stringify(r))); }
  finally {peer.copyServing=false;}
}
async function receive(peer, payload) {
  const s=peer.shared;
  if(!s.adminSecretKey||!s.permissions.isCreator||payload.length>LIMIT)throw new Error('Unexpected recovery copy');
  const r=JSON.parse(payload.toString('utf8'));
  if(r.device!==peer.device)throw new Error('Invalid recovery copy author');
  if(r.incident!==peer.requestedCopy||r.incident!==s.incident?.id)return;
  if(r.cont < s.continuation)return;
  const id=await save(s,r);s.emit('permission');
  transfer(s,id,r);
}
function transfer(s,id,r) {
  s.copyTransfers ||= new Map();
  if(s.readyCopies?.has(id)||s.copyTransfers.has(id)||s.stopping)return;
  // Loading an incident after restart and retrying a dropped transfer follow the same path.
  // Never await this on the receiving frame chain: its baseline replies use that chain.
  const work=s.runtime.fetchNamed([r.cut.index,...Object.values(r.cut.docs)].map(ref=>ref.hash))
    .then(()=>{s.readyCopies ||= new Set();s.readyCopies.add(id);s.emit('permission');})
    .catch(e=>{if(!s.stopping)s.emit('problem',e);})
    .finally(()=>s.copyTransfers.delete(id));
  s.copyTransfers.set(id,work);
}

async function selectedPacket(s, incident, id, check) {
  if(!HASH.test(id))throw new Error('Choose a recovery copy');
  const copies=await load(s,incident);check();const r=copies.find(([key])=>key===id)?.[1];
  if(!r)throw new Error('That recovery copy is no longer available');verify(s,r);
  await s.runtime.fetchNamed([r.cut.index,...Object.values(r.cut.docs)].map(ref=>ref.hash));check();
  const index=new Y.Doc();
  try {
    const bytes=await s.runtime.checkpoints.get(r.cut.index.hash);check();if(!bytes||bytes.length!==r.cut.index.size)throw new Error('The recovery copy is incomplete');
    Y.applyUpdate(index,bytes);
    // The creator approves content, not the remote copy's membership, administration or group-key distribution.
    for(const name of controls){const target=index.getMap(name);target.clear();for(const [key,value]of s.docs.index.getMap(name))target.set(key,JSON.parse(JSON.stringify(value)));}
    const cut={index:await s.runtime.checkpoints.put(Y.encodeStateAsUpdate(index)),docs:{...r.cut.docs}};check();
    const p=s.permissions;
    return p.make({cut,locked:[...p.heads.values()].some(h=>h.locked),readOnly:[...p.readOnly],memberPins:p.memberPins,invitesOff:p.invitesOff,memberInvites:p.memberInvites,areas:p.areas,everyone:p.everyone});
  } finally {index.destroy();}
}
function summaries(s, rows) {
  return rows.map(([id,r])=>({id,device:r.device,name:r.device===s.device.publicKey.toString('hex')?'Your copy':`${r.alias}’s copy`,
    available:r.device===s.device.publicKey.toString('hex')||s.readyCopies?.has(id)===true,
    you:r.device===s.device.publicKey.toString('hex'),at:r.at,changed:r.changed,...r.counts,checkpoint:r.cut.index.hash}));
}
module.exports={capture,load,request,receive,selectedPacket,summaries,verify};
