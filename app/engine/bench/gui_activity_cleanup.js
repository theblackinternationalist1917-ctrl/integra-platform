const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {launch}=require('/Users/anonymous/Documents/Experimental Harness/bench/gui_cdp');
(async()=>{
 const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'integra-activity-'));
 const vault=path.join(scratch,'vault'),profile=path.join(scratch,'profile'),out='/Users/anonymous/Documents/Experimental Harness/ops/probes/activity-cleanup-20261024';
 await fs.mkdir(vault); await fs.mkdir(profile); await fs.writeFile(path.join(vault,'Welcome.md'),'# Activity layout check\n');
 const dir=path.join(profile,'history',crypto.createHash('sha256').update(vault).digest('hex').slice(0,32)); await fs.mkdir(dir,{recursive:true});
 await fs.writeFile(path.join(dir,'ai.json'),JSON.stringify([{id:'fixture-1',kind:'chat',chat:'fixture-chat',prompt:'Read over the outlines in the outlines folder, gather a list of the texts that are mentioned.',answer:'Fixture answer',start:Date.now()-60000,end:Date.now(),status:'completed',sources:['Welcome.md']} ]));
 let app;
 try{
  app=await launch('activity',{vault,profile,out,executable:process.env.REVIEW_APP||null,appPath:process.env.REVIEW_GUI||'/Users/anonymous/Documents/Integra GUI',env:{INTEGRA_KEYCHAIN:path.join(scratch,'unused.keychain-db')}});
  assert(await app.until("document.querySelector('#crumb')?.textContent === 'Welcome.md'",15000),await app.page.js("document.body.innerText.slice(0,1500)")); await app.page.js("document.querySelector('#view-ai').click();true");
  assert(await app.until("document.querySelector('.hx-chat')"));
  const results=[];
  for(const width of [240,280,320,400,700]){
   await app.page.js(`document.querySelector('.panel-right').style.cssText='width:${width}px;min-width:${width}px;max-width:${width}px'`);
   const m=await app.page.js(`(()=>{const root=document.querySelector('.hx-ai-history'),tabs=root.querySelector('.hx-tabs'),scope=root.querySelector('.hx-scope'),r=x=>{const b=x.getBoundingClientRect();return {x:b.x,y:b.y,w:b.width,h:b.height}};return {width:${width},tabs:r(tabs),scope:r(scope),buttons:[...root.querySelectorAll('.hx-tabs > button,.hx-scope button')].map(x=>({text:x.textContent,...r(x),scroll:x.scrollWidth,client:x.clientWidth})),overflow:tabs.scrollWidth>tabs.clientWidth};})()`);
   assert(m.scope.y>=m.tabs.y+m.tabs.h-1,JSON.stringify(m));assert(!m.overflow,JSON.stringify(m));
   assert(m.buttons.every(b=>b.h<35&&b.scroll<=b.client+1),JSON.stringify(m));results.push(m);
  }
  await app.page.js("document.querySelector('.panel-right').style.cssText='width:300px;min-width:300px;max-width:300px';true");
  await app.page.js("document.querySelector('.hx-scope button:last-child').click();true");
  assert(await app.until("document.querySelector('.hx-scope button:last-child').getAttribute('aria-pressed')==='true' && !!document.querySelector('.hx-chat')"));
  for(const section of ['research','saved','chats']){
   await app.page.js(`document.querySelector('[data-section=${section}]').click();true`);
   assert(await app.until(`document.querySelector('[data-section=${section}]').getAttribute('aria-selected')==='true'`));
   assert.equal(await app.page.js("document.querySelector('.hx-tabs').children.length"),3);
  }
  await app.shot('activity-cleaned');
  const clip=await app.page.js("(()=>{const b=document.querySelector('.activity').getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:190,scale:1}})()");
  const shot=await app.page.send('Page.captureScreenshot',{format:'png',clip});await fs.writeFile(path.join(out,'activity-detail.png'),Buffer.from(shot.data,'base64'));
  const tokenResult=await app.page.js(`(async()=>{const {appUpdatesSection}=await import('./js/appUpdatesSettings.js');const api={status:async()=>({private:true,current:'0.1.11',mode:'notice',state:'idle'}),releaseToken:async op=>({saved:op==='status'}),onChange:()=>()=>{}};const box=await appUpdatesSection(api);document.body.append(box);const remove=box.querySelector('.release-token .quiet-action');if(remove.hidden)throw Error('Remove missing before deletion');remove.click();await new Promise(r=>setTimeout(r,50));const result={hidden:remove.hidden,label:box.querySelector('.release-token .setting-actions button').textContent};box.remove();return result;})()`);
  assert.deepEqual(tokenResult,{hidden:true,label:'Save token'});console.log('PASS: removing the saved release token resets the controls.');
  await fs.writeFile(path.join(out,'layout-results.json'),JSON.stringify({results,checks:['five widths without overflow or wrapping','scope filtering preserves chat','all three tabs switch and retain selected state'],errors:app.errors()},null,2));
  console.log('PASS: activity layout at 240/280/320/400/700px; scope filter; Chats/Research/Tasks switching.');
 }finally{if(app){app.page.close();app.main.close();try{process.kill(-app.child.pid,'SIGTERM')}catch{}}await fs.rm(scratch,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
