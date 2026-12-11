'use strict';
// Launch the exact built app with a disposable vault/profile, then check its screenshot.
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const output=path.resolve(process.argv[2]||'out/native'),scratch=path.resolve(process.argv[3]||'smoke'),pkg=require('../package.json');
const lite=pkg.name==='integra-lite',arch=process.env.INTEGRA_BUILD_ARCH||process.arch;
let executable=process.platform==='darwin'?path.join(output,`${arch==='arm64'?'apple-silicon':'intel'}.noindex`,`${pkg.productName}.app/Contents/MacOS/Integra`)
 :process.platform==='win32'?path.join(output,'win-unpacked',lite?'IntegraLite.exe':'Integra.exe'):path.join('/opt',lite?'Integra Lite':'Integra',lite?'integra-lite':'integra');
const vault=path.join(scratch,'vault'),profile=path.join(scratch,'profile'),image=path.join(scratch,`${process.platform}-${arch}.png`);
fs.mkdirSync(vault,{recursive:true});fs.writeFileSync(path.join(vault,'Welcome.md'),'# Packaged Integra\n\nNative build check.\n');
const args=['--vault',vault,'--open','Welcome.md','--shot',image,'--user-data-dir='+profile];
let command=executable;if(process.platform==='linux'){command='xvfb-run';args.unshift('-a',executable);}
const run=spawnSync(command,args,{timeout:120000,encoding:'utf8',env:{...process.env,ELECTRON_ENABLE_LOGGING:'1'}});
if(run.stdout)process.stdout.write(run.stdout);if(run.stderr)process.stderr.write(run.stderr);
if(run.error||run.status!==0||!fs.existsSync(image)||fs.statSync(image).size<1000){console.error('Packaged smoke failed');process.exitCode=1;}else console.log('Packaged app rendered with a fresh profile.');
