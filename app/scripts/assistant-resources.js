'use strict';
// Only explicitly staged, hash-verified public runtimes are bundled. Never copy a user's auth profile.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function nativeResources(root,platform,arch,{speech=process.env.INTEGRA_REQUIRE_LOCAL_SPEECH==='1',claude=process.env.INTEGRA_REQUIRE_CLAUDE==='1'}={}) {
 const resources=[];
 for(const [name,required,files]of [
  ['speech',speech,[platform==='win32'?'whisper-cli.exe':'whisper-cli','model.bin','THIRD_PARTY_NOTICES.md']],
  ['claude',claude,[platform==='win32'?'claude.exe':'claude','LICENSE.md']],
 ]){
  const from=path.join(root,'vendor',name,`${platform}-${arch}`);
  if(!fs.existsSync(from)){if(required)throw new Error(`Stage ${name} runtime for ${platform}-${arch} before packaging.`);continue;}
  const manifest=JSON.parse(fs.readFileSync(path.join(from,'manifest.json'),'utf8'));
  if(manifest.platform!==platform||manifest.arch!==arch||!manifest.files||files.some(file=>!manifest.files[file]))throw new Error(`Incomplete ${name} runtime manifest`);
  const seen=new Set();
  const walk=dir=>{for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
   if(entry.isSymbolicLink()||entry.name.startsWith('.'))throw new Error('Runtime resources must not contain symlinks or private files');
   const file=path.join(dir,entry.name);if(entry.isDirectory()){walk(file);continue;}const rel=path.relative(from,file).split(path.sep).join('/');if(rel==='manifest.json')continue;
   const hash=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');if(manifest.files[rel]!==hash)throw new Error(`Unverified runtime resource: ${name}/${rel}`);seen.add(rel);
  }};walk(from);
  if(Object.keys(manifest.files).some(rel=>!seen.has(rel)))throw new Error(`Missing ${name} runtime resource`);
  resources.push({from,to:name});
 }
 return resources;
}
function copyNativeResources(root,destination,platform,arch){for(const resource of nativeResources(root,platform,arch))fs.cpSync(resource.from,path.join(destination,resource.to),{recursive:true});}
module.exports={nativeResources,copyNativeResources};
