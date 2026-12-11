'use strict';
// Short clips ride inside immutable signed messages; group payloads remain group-encrypted.
const MAX_BYTES = 256 * 1024, MAX_MS = 60000;
const MIMES = new Set(['audio/webm','audio/ogg','audio/mp4']);
function readVoice(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== 'data,duration,mime'
    || !MIMES.has(v.mime) || !Number.isSafeInteger(v.duration) || v.duration < 1 || v.duration > MAX_MS
    || typeof v.data !== 'string' || v.data.length > Math.ceil(MAX_BYTES/3)*4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(v.data)) return null;
  const bytes=Buffer.from(v.data,'base64');
  if (!bytes.length || bytes.length>MAX_BYTES || bytes.toString('base64')!==v.data) return null;
  const head=bytes.subarray(0,64), ascii=head.toString('latin1');
  const valid=v.mime==='audio/webm' ? head.subarray(0,4).equals(Buffer.from([26,69,223,163]))
    : v.mime==='audio/ogg' ? ascii.startsWith('OggS') : ascii.slice(4,8)==='ftyp';
  return valid ? {mime:v.mime,duration:v.duration,data:v.data} : null;
}
function requireVoice(v) {const out=readVoice(v);if(!out)throw new Error('Record a voice note under one minute (256 KB).');return out;}
function hasVoice(doc) {return ['chat','groupChat','dmChat'].some(name=>doc?.share.has(name)&&[...doc.getMap(name).values()].some(v=>v?.voice));}
module.exports={MAX_BYTES,MAX_MS,readVoice,requireVoice,hasVoice};
