#!/usr/bin/env electron
'use strict';
/* Exercise the real settings DOM in Electron, without a real credential or provider request. */
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-ai-settings-'));
  let window;
  try {
    await app.whenReady();
    const fixture = path.join(scratch, 'index.html');
    await fs.writeFile(fixture, '<!doctype html><html><body></body></html>');
    window = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } });
    await window.loadFile(fixture);
    const moduleURL = pathToFileURL(path.resolve(__dirname, '../src/renderer/js/assistantSettings.js')).href;
    const result = await window.webContents.executeJavaScript(`(async () => {
      const { settingsForm } = await import(${JSON.stringify(moduleURL)});
      const clone = value => JSON.parse(JSON.stringify(value));
      let saved = {settings:{provider:'openai-compatible',base_url:'https://old.chutes.ai/v1',key_env:'OLD_API_KEY',model:'old-model',
        research_model:'old-research',provider_tools:true,chutes_id:'old-deployment',verifier:'rules'},providerProfiles:{}};
      const credentialWrites = [], credentialValues = {};
      let stopCount = 0;
      const api = {
        settings: async value => { if (value) saved = clone(value); return clone(saved); },
        credentials: async (op, args) => {
          if (op === 'credentials.set') { credentialWrites.push(clone(args)); credentialValues[args.name] = args.value; }
          if (op === 'credentials.delete') delete credentialValues[args.name];
          return {credentials:Object.fromEntries((args.names || [args.name]).map(name => [name,Boolean(credentialValues[name])]))};
        },
        providerModels: async () => ({base_url:saved.settings.base_url,models:[
          {id:'private-tools',name:'Private tools',privacy:'private',tools:true},
          {id:'private-chat',name:'Private chat',privacy:'private',tools:false}]}),
        apple: async () => ({available:false}),
        models:{list:async()=>({models:[]}),onProgress:()=>()=>{stopCount++;}}
      };
      const form = await settingsForm(api); document.body.append(form.element);
      const query = selector => form.element.querySelector(selector);
      const change = (selector,value) => { const node=query(selector);node.value=value;node.dispatchEvent(new Event('change')); };
      const tick = () => new Promise(resolve => setTimeout(resolve,0));
      const assert = (condition,message) => {if(!condition)throw Error(message);};
      query('.key-row input').value='do-not-carry-this-key';
      change('[aria-label=Provider]','venice');
      assert(query('.key-row input').value === '', 'provider switch must clear a pasted key');
      assert(query('[aria-label="API URL"]').value === 'https://api.venice.ai/api/v1','Venice preset');
      assert(!form.element.textContent.includes('Key name'),'no internal credential names in the form');
      query('.key-row input').value='fixture-venice-secret';
      await form.save();
      assert(saved.settings.verifier === 'rules','independent settings preserved');
      assert(!saved.settings.chutes_id && !saved.settings.research_model,'deployment and research models cannot follow provider switch');
      assert(saved.settings.provider_tools === undefined,'old tool capability cannot follow provider switch');
      assert(credentialWrites[0].name === 'VENICE_API_KEY','Venice credential uses its own slot');
      assert(query('.key-row input').value === '', 'saved secret cleared');
      [...query('.ai-service').querySelectorAll('button')].find(b=>b.textContent === 'Refresh models').click();
      for(let i=0;i<30 && !query('[role=status]').textContent.includes('2 models');i++)await tick();
      assert(query('[role=status]').textContent.includes('2 models'),'discovered models displayed');
      assert([...query('[aria-label=Model]').options].some(o=>o.textContent.includes('private')),'privacy label displayed');
      change('[aria-label=Model]','private-tools'); await form.save();
      assert(saved.settings.model === 'private-tools' && saved.settings.provider_tools === true,'discovered tool support saved');
      change('[aria-label=Model]','private-chat'); await form.save();
      assert(saved.settings.provider_tools === false,'chat-only capability follows model selection');
      change('[aria-label=Provider]','deepseek');
      assert(query('[aria-label="API URL"]').value === 'https://api.deepseek.com','same endpoint control for another provider');
      await form.save();
      assert(saved.settings.provider_tools === undefined,'capability does not leak to DeepSeek');
      change('[aria-label=Provider]','venice');
      assert(form.model() === 'private-chat','per-connection model remembered');
      await form.save();
      assert(saved.settings.model === 'private-chat','restored model saved');
      form.clear(); assert(stopCount===1,'local-model subscription cleaned up');
      return {providers:query('[aria-label=Provider]').options.length,models:query('[aria-label=Model]').options.length,credentialWrites:credentialWrites.length};
    })()`);
    const { CONNECTIONS } = await import(pathToFileURL(path.resolve(__dirname, '../src/renderer/js/aiConnections.js')).href);
    assert.equal(result.providers, Object.keys(CONNECTIONS).length);
    console.log('AI settings smoke passed: shared controls, provider profiles, key isolation, live catalog, privacy labels, tool capabilities, deployment cleanup and listener cleanup.');
  } finally {
    window?.destroy(); await fs.rm(scratch, { recursive: true, force: true });
  }
  app.quit();
})().catch(error => { console.error(error); app.exit(1); });
