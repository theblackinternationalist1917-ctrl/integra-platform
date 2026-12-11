'use strict';
/* Real renderer layout checks with disposable data; never opens a user's vault or keychain. */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const baseline = process.argv.includes('--baseline');
const scratch = path.join(os.tmpdir(), `integra-layout-${process.pid}`);
const output = path.resolve(__dirname, '../docs/ui-audit-2026-11-03');
app.setPath('userData', scratch);
app.whenReady().then(async () => {
  let win;
  const checks = [];
  try {
    const base = path.resolve(__dirname, '../src/renderer');
    const url = file => pathToFileURL(path.join(base, file)).href;
    await fs.mkdir(scratch, { recursive: true }); await fs.mkdir(output, { recursive: true });
    let html = await fs.readFile(path.join(base, 'index.html'), 'utf8');
    html = html.replace(/<script\b[^>]*type="module"[^>]*>[\s\S]*?<\/script>/g, '');
    html = html.replace('<head>', `<head><base href="${url('index.html')}">`);
    const fixture = path.join(scratch, 'fixture.html'); await fs.writeFile(fixture, html);
    win = new BrowserWindow({ show: false, width: 1200, height: 800, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    const js = expression => win.webContents.executeJavaScript(expression);
    const settle = () => js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    const resize = async (width, height) => {
      win.setContentSize(width, height);
      for (let i = 0; i < 100; i++) {
        if (await js(`innerWidth === ${width} && innerHeight === ${height}`)) { await settle(); return; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error('Window did not resize');
    };
    const check = async (name, expression) => {
      await new Promise(resolve => setTimeout(resolve, 120));
      await settle();
      const result = await js(expression); checks.push({ name, ...result });
      console.log(`${result.ok ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(result)}`);
    };
    const screenshot = async name => { await new Promise(resolve => setTimeout(resolve, 120)); await fs.writeFile(path.join(output, `${baseline ? 'before' : 'after'}-${name}.png`), (await win.webContents.capturePage()).toPNG()); };
    await win.loadFile(fixture);
    await js(`(async () => {
      document.documentElement.dataset.palette = 'dark'; document.documentElement.dataset.motion = 'off';
      const { sharePanel } = await import(${JSON.stringify(url('js/sharePanel.js'))});
      window.longPath = 'Research/' + 'Long folder name/'.repeat(12) + 'Notes.md';
      window.state = {alias:'Anonymous',vault:{open:true,name:'Non-Sul Workspace Test',online:true,isAdmin:true,isCreator:true,permissionsReady:true,memberPins:true,
        members:[{you:true,creator:true,device:'creator',alias:'Anonymous',online:true}],
        permissions:[{path:longPath,readOnly:false}],recovery:{active:false,requests:[]}}};
      window.collab = {state,refresh:async()=>{},presence:()=>[],flush:async()=>{}};
      window.api = {collab:{onChat:()=>()=>{},onChanged:()=>()=>{},groups:async()=>({groups:[],people:[]}),chat:async()=>null},voice:{}};
      const anchor = document.getElementById('share-button'); anchor.closest('.share-area').hidden = false;
      window.share = sharePanel({api,collab,anchor,setStatus(){}}); anchor.click();
      await Promise.resolve(); document.querySelector('[data-action="share"]').click();
      await document.fonts.ready;
      window.contained = (child, parent) => {const c=child.getBoundingClientRect(),p=parent.getBoundingClientRect();return c.left>=p.left-1&&c.right<=p.right+1;};
      window.measureShare = () => {
        const p=document.querySelector('.share-panel'),r=p.getBoundingClientRect();
        return {ok:p.scrollWidth<=p.clientWidth+1&&r.left>=8&&r.right<=innerWidth-8&&r.bottom<=innerHeight-8,
          classes:p.className,cssWidth:getComputedStyle(p).width,client:p.clientWidth,scroll:p.scrollWidth,left:r.left,right:r.right,bottom:r.bottom,viewport:[innerWidth,innerHeight]};
      };
    })()`);
    await check('sharing selector fits the panel', 'measureShare()');
    await screenshot('sharing');
    await resize(380, 560);
    await check('sharing stays inside a resized window', 'measureShare()');
    await screenshot('sharing-narrow');
    await js(`share.close();document.querySelector('.share-panel').remove();document.getElementById('app').hidden=true;`);
    // Exercise the real Community view in a constrained centre (also happens with side panels open).
    await js(`(async()=>{
      const {communityView}=await import(${JSON.stringify(url('js/communityView.js'))});
      localStorage.setItem('integra.community.folded',JSON.stringify({left:false,right:false}));
      window.community=document.createElement('section');community.className='community';document.body.append(community);
      window.communityUI=communityView({api,collab,section:community,setStatus(){}});await communityUI.show();
      window.measureCommunity=()=>{const m=community.querySelector('.cm-middle'),i=community.querySelector('.cm-input'),b=community.querySelector('.cm-box');
        return {ok:community.scrollWidth<=community.clientWidth+1&&m.clientWidth>=Math.min(280,community.clientWidth)&&contained(i,b),
          width:community.clientWidth,scroll:community.scrollWidth,classes:community.className,cols:getComputedStyle(community).gridTemplateColumns,middle:m.clientWidth,input:i.getBoundingClientRect().width};};
    })()`);
    await check('Community leaves room for the conversation', 'measureCommunity()');
    await screenshot('community-narrow');
    await resize(1200, 800);
    await check('Community composer fits at desktop size', 'measureCommunity()');
    await js(`communityUI.destroy();community.remove()`);
    await resize(380, 560);
    await js(`(async()=>{
      const {newsView}=await import(${JSON.stringify(url('js/newsView.js'))});
      window.news=document.createElement('section');news.className='news';document.body.append(news);
      api.news={sets:async()=>[{path:'Feeds.md',title:'Research',sources:[]}],items:async()=>[{id:'one',title:'An unusually long headline '+ 'unbroken'.repeat(32),sourceTitle:'Source',summary:['Article summary'],link:'https://example.com'}],refresh:async()=>{},sources:async()=>[]};
      window.newsUI=newsView({api,section:news,setStatus(){}});await newsUI.show();
    })()`);
    await check('News controls fit a narrow reading pane', `(()=>{const c=news.querySelector('.news-controls');return {ok:c.scrollWidth<=c.clientWidth+1,width:c.clientWidth,scroll:c.scrollWidth}})()`);
    await check('News headlines stay inside their cards', `(()=>{const t=news.querySelector('.news-title'),c=news.querySelector('.news-item');return {ok:t.scrollWidth<=t.clientWidth+1&&contained(t,c),width:t.clientWidth,scroll:t.scrollWidth}})()`);
    await check('inactive News page cannot receive focus', `(()=>{const p=news.querySelector('.news-sets');return {ok:p.inert}})()`);
    await screenshot('news-narrow');
    await js(`news.querySelector('.news-add-button').click()`);
    await check('News add form stays on screen', `(()=>{const p=news.querySelector('.news-add'),r=p.getBoundingClientRect();return {ok:p.scrollWidth<=p.clientWidth+1&&r.bottom<=innerHeight-8,width:p.clientWidth,scroll:p.scrollWidth,bottom:r.bottom}})()`);
    await screenshot('news-add-narrow');
    await js(`newsUI.hide();news.remove();document.getElementById('app').hidden=false`);
    await resize(1200, 800);
    await js(`(async()=>{
      const {emptyState}=await import(${JSON.stringify(url('js/emptyState.js'))});
      const {DEFAULTS,formatCombo}=await import(${JSON.stringify(url('js/keys.js'))});
      window.invoked=[];window.bindings={...DEFAULTS};
      emptyState({emptyState:document.getElementById('empty-state')},()=>{}, {run:id=>invoked.push(id),label:id=>formatCombo(bindings[id],'darwin')})('empty');
      document.getElementById('empty-state').dispatchEvent(new Event('pointerenter'));
      document.getElementById('empty-state').setAttribute('data-open','');
    })()`);
    await check('empty-state shortcuts include all the new views and run their bound actions', `(()=>{
      const ids=['toggleAtlas','toggleNews','toggleBrowser','toggleCommunity'];
      const ok=ids.every(id=>{const b=document.querySelector('.es-option[data-action="'+id+'"]');if(!b?.querySelector('kbd').textContent)return false;b.click();return invoked.includes(id)});
      return {ok};
    })()`);
    await check('empty-state buttons fit the editor', `(()=>{const l=document.querySelector('.es-options'),e=document.getElementById('empty-state');return {ok:contained(l,e)&&l.scrollWidth<=l.clientWidth+1&&l.getBoundingClientRect().bottom<=e.getBoundingClientRect().bottom,width:l.clientWidth,scroll:l.scrollWidth}})()`);
    await screenshot('empty-shortcuts');
    // Both reading views occupy a narrow centre, with each toolbar and home block constrained to its pane.
    await js(`(async()=>{
      const {browserView}=await import(${JSON.stringify(url('js/browserView.js'))});
      const {centreViews}=await import(${JSON.stringify(url('js/centreViews.js'))});window.centres=centreViews;
      api.browser={onToggle(){},onState(){},show:async()=>{},go:async()=>{},action:async()=>{}};
      window.browser=browserView({api,keymap:{pushEscape:()=>()=>{}}});
      document.querySelector('.center').append(news);await newsUI.show();
      await centreViews.open('browser');
    })()`);
    await resize(900, 650);
    await check('News and browser toolbars stay inside their panes', `(()=>{
      const n=news.getBoundingClientRect(),w=document.querySelector('.web-browser'),b=w.getBoundingClientRect(),t=w.querySelector('.web-toolbar');
      return {ok:Math.abs(n.right-b.left)<2&&t.scrollWidth<=t.clientWidth+1&&contained(t.querySelector('input'),w)&&contained(t.querySelector('button:last-child'),w),news:n.width,browser:b.width,toolbar:t.scrollWidth};
    })()`);
    await check('browser home and search remain visible beside News', `(()=>{
      const w=document.querySelector('.web-browser'),h=w.querySelector('.web-home').getBoundingClientRect(),t=w.querySelector('.web-toolbar').getBoundingClientRect(),b=w.getBoundingClientRect();
      return {ok:h.left>=b.left&&h.right<=b.right&&h.top>=t.bottom&&h.bottom<=b.bottom,home:[h.left,h.right,h.top,h.bottom],pane:[b.left,b.right,b.top,b.bottom]};
    })()`);
    await screenshot('reading-split');
    await js(`browser.close();newsUI.hide();news.remove();`);
    await resize(1440, 900);
    // The actual activity router and expand control own Community at both sizes.
    await js(`(async()=>{
      const {activity}=await import(${JSON.stringify(url('js/activity.js'))});
      const {assistantView}=await import(${JSON.stringify(url('js/assistantView.js'))});
      const {communitySetup}=await import(${JSON.stringify(url('js/communitySetup.js'))});
      const off=()=>()=>{};
      api.reminders={onChanged:off,onShow:off,takeShow:async()=>false,list:async()=>[]};api.tasks={onChanged:off,list:async()=>[]};
      api.collab.chat=async(channel='')=>({vault:'fixture',channel,channels:[{id:'',name:'Everyone'},{id:'dm:peer',name:'Private test',dm:true}],messages:[],readers:[],canManage:false});
      collab.shared=true;
      window.pages=activity({panel:document.getElementById('panel-right'),api,assistant:{},setStatus(){}});
      window.wide=assistantView({row:document.querySelector('.body-row'),assistant:document.getElementById('panel-right'),editorColumn:document.querySelector('.center'),toggle:document.getElementById('assistant-expand')});
      window.communityPanel=communitySetup({api,collab,pages,setStatus(){}});
      communityPanel.toggle();
    })()`);
    await check('Community opens in the right panel alongside the editor', `(()=>{const c=document.querySelector('.community'),p=document.getElementById('panel-right');return {ok:p.contains(c)&&pages.page==='community'&&!wide.wide&&c.querySelector('.cm-middle').clientWidth>0}})()`);
    await js(`window.dispatchEvent(new CustomEvent('integra:group-discussion',{detail:'dm:peer'}))`);
    await settle();
    await js(`document.querySelector('.cm-input').value='Unsent private message';document.getElementById('assistant-expand').click()`);
    await check('expanding Community reveals the full layout and preserves the conversation and draft', `(()=>{
      const c=document.querySelector('.community');return {ok:wide.wide&&pages.page==='community'&&!c.classList.contains('is-compact')&&c.querySelector('.cm-left').getBoundingClientRect().width>=180&&c.querySelector('.cm-right').getBoundingClientRect().width>=180&&c.querySelector('.cm-left').getBoundingClientRect().left<c.querySelector('.cm-middle').getBoundingClientRect().left&&c.querySelector('.cm-room-name').textContent==='Private test'&&c.querySelector('.cm-input').value==='Unsent private message',width:c.clientWidth,classes:c.className};
    })()`);
    await screenshot('community-expanded');
    await js(`document.getElementById('assistant-expand').click()`);
    await check('shrinking Community returns to the same right-panel chat', `(()=>{const c=document.querySelector('.community');return {ok:!wide.wide&&pages.page==='community'&&!c.hidden&&c.querySelector('.cm-room-name').textContent==='Private test'&&c.querySelector('.cm-input').value==='Unsent private message'}})()`);
    await check('the initial vault-open notification preserves an already open chat', `(async()=>{
      window.dispatchEvent(new CustomEvent('integra:vault-opened',{detail:'/fixture/vault'}));
      await Promise.resolve();return {ok:pages.page==='community'&&document.querySelector('.cm-input').value==='Unsent private message'};
    })()`);
    await check('Community composer hides the send arrow and centres its microphone', `(()=>{
      const b=document.querySelector('.cm-box'),m=b.querySelector('.voice-mic').getBoundingClientRect(),i=b.querySelector('.cm-input').getBoundingClientRect();
      return {ok:getComputedStyle(b.querySelector('.cm-send')).display==='none'&&Math.abs((m.top+m.bottom)/2-(i.top+i.bottom)/2)<2&&m.right<i.right&&m.left>i.left};
    })()`);
    await screenshot('community-panel');
    const composer = await js(`(()=>{const r=document.querySelector('.cm-box').getBoundingClientRect();return {x:Math.floor(r.x),y:Math.floor(r.y),width:Math.ceil(r.width),height:Math.ceil(r.height)}})()`);
    await fs.writeFile(path.join(output,'after-community-composer.png'),(await win.webContents.capturePage(composer)).toPNG());
    await js(`document.getElementById('assistant-expand').click()`);
    await check('compressed empty-state buttons hide key badges without losing labels', `(()=>{
      const e=document.getElementById('empty-state'),buttons=[...e.querySelectorAll('.es-option')];
      return {ok:buttons.every(b=>getComputedStyle(b.querySelector('kbd')).display==='none'&&b.scrollWidth<=b.clientWidth+1),width:e.clientWidth};
    })()`);
    await screenshot('empty-compressed');
    await fs.writeFile(path.join(output, `${baseline ? 'before' : 'after'}-checks.json`), JSON.stringify(checks, null, 2)+'\n');
    if (!baseline) assert.deepEqual(checks.filter(c => !c.ok), [], 'UI layout checks failed');
  } catch (error) { console.error(error); process.exitCode = 1; }
  finally { win?.destroy(); await fs.rm(scratch, { recursive: true, force: true }); app.exit(process.exitCode || 0); }
});
