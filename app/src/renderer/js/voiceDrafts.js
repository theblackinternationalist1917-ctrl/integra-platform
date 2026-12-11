let database;
const db=()=>database ||= new Promise((resolve,reject)=>{const r=indexedDB.open('integra-voice-drafts',1);r.onupgradeneeded=()=>r.result.createObjectStore('clips');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
export async function voiceDraft(key,value) {
 const database=await db();return new Promise((resolve,reject)=>{const tx=database.transaction('clips',value===undefined?'readonly':'readwrite'),store=tx.objectStore('clips');let result;
 const request=value===undefined?store.get(key):value===null?store.delete(key):store.put(value,key);
 request.onsuccess=()=>{result=request.result;};tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});
}
