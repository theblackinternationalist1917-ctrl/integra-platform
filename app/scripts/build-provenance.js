'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),pkg=require('../package.json');
function sha256(file){const hash=crypto.createHash('sha256'),fd=fs.openSync(file,'r'),buffer=Buffer.alloc(1024*1024);try{for(let n;(n=fs.readSync(fd,buffer,0,buffer.length,null));)hash.update(buffer.subarray(0,n));}finally{fs.closeSync(fd);}return hash.digest('hex');}
function manifest(directory){
 const engine=JSON.parse(fs.readFileSync(path.join(root,'engine/SOURCE_REVISION.json'),'utf8'));
 for(const [name,hash]of Object.entries(engine.files))if(sha256(path.join(root,'engine',name))!==hash)throw new Error('Engine source differs from its manifest: '+name);
 const files=fs.readdirSync(directory).filter(name=>/\.(dmg|exe|AppImage|deb|flatpak|apk|zip)$/.test(name)).sort();if(!files.length)throw new Error('No native artifacts to record');
 const artifacts=files.map(name=>({name,bytes:fs.statSync(path.join(directory,name)).size,sha256:sha256(path.join(directory,name))}));
 const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim(),sourceCommit=git('rev-parse','HEAD');
 const platform=process.env.INTEGRA_BUILD_PLATFORM||process.platform,arch=process.env.INTEGRA_BUILD_ARCH||process.arch,mobile=['android','ios'].includes(platform);
 const sourceDirty=Boolean(git('status','--porcelain'));if(sourceDirty&&process.env.CI)throw new Error('Source changed during this build: '+git('status','--porcelain'));
 let parent=null;
 if(process.env.INTEGRA_PARENT_PROVENANCE){
  parent=JSON.parse(fs.readFileSync(process.env.INTEGRA_PARENT_PROVENANCE,'utf8'));
  const input=process.env.INTEGRA_PARENT_ARTIFACT,entry=parent.artifacts.find(a=>a.name===path.basename(input||''));
  if(parent.sourceCommit!==sourceCommit||parent.product!==pkg.productName||!entry||sha256(input)!==entry.sha256)throw new Error('Parent installer provenance does not match this source and input.');
 }
 const resources=mobile?[]:require('./assistant-resources').nativeResources(root,process.platform,arch);
 const runtimeInputs=parent?.runtimeInputs||resources.map(r=>({name:r.to,manifest:JSON.parse(fs.readFileSync(path.join(r.from,'manifest.json'),'utf8'))}));
 const nativePeer=mobile?JSON.parse(fs.readFileSync(path.join(root,'mobile/plugins/native-peer',platform==='android'?'android/src/main/assets/peer-manifest.json':'ios/Sources/IntegraPeer/Resources/peer-manifest.json'),'utf8')):null;
 if(nativePeer&&nativePeer.sourceCommit!==sourceCommit)throw new Error('Native peer bundle is from another source revision.');
 const resolved=platform==='ios'?path.join(root,'mobile/ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved'):null;
 const swiftPackages=resolved&&fs.existsSync(resolved)?{sha256:sha256(resolved),pins:JSON.parse(fs.readFileSync(resolved,'utf8')).pins}:null;
 const record={schema:1,product:pkg.productName,version:pkg.version,sourceCommit,sourceDirty,engineCommit:engine.commit,platform,arch,createdAt:new Date().toISOString(),runtimeInputs,nativePeer,swiftPackages,
  parentInstaller:parent?{sourceCommit:parent.sourceCommit,artifacts:parent.artifacts.filter(a=>a.name.endsWith('.deb'))}:null,
  claudeRuntime:mobile?'available through an authorized signed-in desktop peer':parent?.claudeRuntime||(resources.some(r=>r.to==='claude')?'bundled unmodified runtime':'requires an official local Claude Code installation'),
  signing:platform==='ios'?'unsigned archive; Xcode project requires local signing':platform==='android'?'private consistent preview key; debuggable test APK':['macos','darwin'].includes(platform)?'ad-hoc local signature; not notarized':'unsigned installer',
  workflowRun:process.env.GITHUB_RUN_ID?`https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`:null,
  releasePublished:false,artifacts};
 fs.writeFileSync(path.join(directory,'build-provenance.json'),JSON.stringify(record,null,2)+'\n');fs.writeFileSync(path.join(directory,'SHA256SUMS'),artifacts.map(a=>`${a.sha256}  ${a.name}`).join('\n')+'\n');return record;
}
if(require.main===module){try{console.log(JSON.stringify(manifest(path.resolve(process.argv[2]||'out/native')),null,2));}catch(e){console.error(e.message);process.exitCode=1;}}
module.exports={manifest,sha256};
