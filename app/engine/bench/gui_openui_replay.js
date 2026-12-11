'use strict';
// Visual QA of the persisted real DeepSeek reply, without another inference request.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process');
const {session,freePort,delay}=require('./gui_cdp');
(async()=>{
 const gui=path.resolve('../Integra GUI'),out=path.resolve('bench/results/openui-deepseek');
 const result=JSON.parse(await fs.readFile(path.join(out,'results.json'),'utf8')).results.find(r=>r.task==='expanded-diagram');
 const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'integra-openui-replay-')),vault=path.join(scratch,'vault');await fs.mkdir(vault);
 await fs.writeFile(path.join(vault,'Enzymes.md'),'# Enzymes\n\nPepsin: stomach, protein, pH 2. Amylase: mouth, starch, pH 7. Trypsin: small intestine, protein, pH 8.\n');
 const port=await freePort(),child=spawn(path.join(gui,'node_modules/.bin/electron'),[gui,'--vault',vault,'--open','Enzymes.md','--user-data-dir='+path.join(scratch,'profile'),'--remote-debugging-port='+port],{stdio:'ignore'});let page;
 const until=async ex=>{for(let i=0;i<150;i++){if(await page.js(ex))return;await delay(100);}throw Error(ex);};
 const shot=async name=>{const{data}=await page.send('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(out,name+'.png'),Buffer.from(data,'base64'));};
 try{
  for(let i=0;i<150&&!page;i++){await delay(100);try{const t=(await(await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t=>t.url.includes('index.html'));if(t)page=await session(t.webSocketDebuggerUrl);}catch{}}
  await until("!!document.querySelector('.assistant-welcome')");await delay(500);
  await page.js("document.documentElement.dataset.motion='off';document.querySelector('.assistant-tools button[aria-pressed=true]')?.click();document.querySelector('#assistant-expand').click();document.querySelector('.body-row').style.setProperty('--wide-center','260px');true");
  await page.js(`(async()=>{const {Assistant}=await import('./js/assistant.js');const context={paint:Assistant.prototype.paint,prompt:document.querySelector('#prompt'),syncAction(){},openSource(){}};const el=document.createElement('div');el.className='msg';el.dataset.from='assistant';document.querySelector('#chat').append(el);Assistant.prototype.render.call(context,el,{text:${JSON.stringify(result.answer)},sources:${JSON.stringify(result.sources)}});return true;})()`);
  await until("document.querySelector('.aui-diagram')?.dataset.orientation === 'horizontal'");
  await page.js("document.querySelector('.aui-diagram').scrollIntoView({block:'center'});true");await delay(300);await shot('diagram-wide');
  await page.js("window.__graph=document.querySelector('.aui-diagram');document.querySelector('#assistant-expand').click();true");await until("window.__graph.dataset.orientation==='vertical'");
  await page.js("document.querySelector('.aui-diagram').scrollIntoView({block:'start'});true");await delay(300);await shot('diagram-panel');
  console.log(JSON.stringify({ok:true,real_reply_replayed:true,wide_and_panel:true,same_diagram:await page.js("window.__graph===document.querySelector('.aui-diagram')")}));
 }finally{page?.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
