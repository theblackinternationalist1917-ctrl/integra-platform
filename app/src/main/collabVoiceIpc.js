'use strict';
const chat=require('./collab/chat'), groupChat=require('./collab/groupChat'), groups=require('./collab/groups');
const {requireVoice,hasVoice}=require('./collab/voice');
const {assertAccess}=require('./collab/contentAccess');
const ID=/^[0-9a-f]{32}$/, dmIpc=require('./collabDmIpc');
function registerVoiceIpc({ipcMain,service,current,channelState,myGroups,blocked}) {
 ipcMain.handle('collab:voice',async(_e,request)=>{
  if(!request||!ID.test(request.id)||!ID.test(request.vault)||typeof request.channel!=='string'||(request.channel&&!ID.test(request.channel)&&!dmIpc.DM.test(request.channel)))throw new Error('Choose a chat first');
  const voice=requireVoice(request.voice),cur=await current();
  if(!cur||cur.id!==request.vault)throw new Error('The selected chat changed. Your recording is saved.');
  const s=cur.shared, token=request.context, dm=request.channel.startsWith('dm:');
  const check=()=>{assertAccess(s);if(service.live(cur.id)!==s||s.stopping||s.disabled||blocked(s)||!token||token.policy!==s.permissions.hash||token.continuation!==s.continuation||token.epoch!==s.epoch||token.groupEpoch!==(request.channel&&!dm?myGroups(s).find(g=>g.id===request.channel)?.epoch:null))throw new Error('This chat changed. Your recording is saved.');};
  check(); const {alias}=await service.registry.read();check();
  const index=s.docs.index, channel=request.channel, me=s.device.publicKey.toString('hex');
  if(dm&&!dmIpc.convOf(s,channel))throw new Error('You are not in this conversation');
  if(channel&&!dm&&!myGroups(s).some(g=>g.id===channel))throw new Error('You are no longer in this group');
  // A retry never writes a second message, and an ID cannot be reused for different content.
  const existing=dm ? dmIpc.readDm(s,channel).find(m=>m.id===request.id) : channel ? groupChat.readGroupChat(index,s.id,channel,e=>{const g=myGroups(s).find(g=>g.id===channel);return g&&groups.openKey(index,g,e,s.device);}).find(m=>m.id===request.id)
    : chat.readChat(index,s.id).find(m=>m.id===request.id);
  if(existing){if(existing.from!==me||JSON.stringify(existing.voice)!==JSON.stringify(voice))throw new Error('Message ID already used');await s.runtime.work(()=>{});check();return channelState(s,cur.id,channel);}
  for(const peer of s.peers||[])if(peer.authed&&peer.chatVoiceVersion!==1){peer.upgradeNeeded=true;peer.close('Update Integra to receive voice notes');}
  if(dm)dmIpc.writeDm(s,channel,{id:request.id,voice,by:alias||'Someone'});
  else if(!channel)chat.writeMessage(index,s.id,s.device,{id:request.id,text:'',voice,by:alias||'Someone'});
  else {const g=myGroups(s).find(g=>g.id===channel),key=groups.openKey(index,g,g.epoch,s.device);if(!key)throw new Error('Waiting for this group to connect');
   groupChat.writeGroupMessage(index,s.id,s.device,{id:request.id,groupId:g.id,epoch:g.epoch,key,text:'',voice,by:alias||'Someone',groups:new Set(groups.readGroups(index).map(g=>g.id))});}
  // Signed evidence is replayed after a crash; acknowledge only once it is saved.
  await s.runtime.work(()=>{});check();
  return channelState(s,cur.id,channel);
 });
}
module.exports={registerVoiceIpc};
