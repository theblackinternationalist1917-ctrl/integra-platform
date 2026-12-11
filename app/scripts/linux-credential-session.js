'use strict';
// Native safeStorage persistence and refused locked-store recovery, using only a disposable keyring.
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert/strict');
const { spawn, spawnSync } = require('child_process');
if (process.argv[2] !== '--inner') {
 assert.ok(process.argv[2], 'Usage: node scripts/linux-credential-session.js <test-root>');
 const root=path.resolve(process.argv[2]), scratch=fs.mkdtempSync(path.join(os.tmpdir(),'integra-secure-store-'));
 fs.mkdirSync(path.join(scratch,'run'),{mode:0o700});
 const services=path.join(scratch,'.local/share/dbus-1/services'); fs.mkdirSync(services,{recursive:true});
 // Exercise a locked collection whose unlock request is denied, without a UI mock.
 fs.writeFileSync(path.join(services,'org.gnome.keyring.SystemPrompter.service'),'[D-BUS Service]\nName=org.gnome.keyring.SystemPrompter\nExec=/bin/false\n');
 const env={...process.env,HOME:scratch,XDG_CONFIG_HOME:path.join(scratch,'.config'),XDG_DATA_HOME:path.join(scratch,'.local/share'),XDG_RUNTIME_DIR:path.join(scratch,'run')};
 delete env.GNOME_KEYRING_CONTROL; delete env.SSH_AUTH_SOCK;
 try {
  const result=spawnSync('xvfb-run',['-a','dbus-run-session',process.execPath,__filename,'--inner',scratch,root],{env,stdio:'inherit',timeout:300000,killSignal:'SIGKILL'});
  assert.equal(result.status,0);
 } finally {fs.rmSync(scratch,{recursive:true,force:true});}
} else {
 const [scratch,root]=process.argv.slice(3);
 const wm=spawn('openbox',[],{stdio:'ignore'});
 const unlocked=spawnSync('gnome-keyring-daemon',['--unlock','--components=secrets'],{input:'temporary-test-password\n',encoding:'utf8',timeout:30000});
 assert.equal(unlocked.status,0,unlocked.stderr);
 for(const line of unlocked.stdout.split('\n')){const eq=line.indexOf('=');if(eq>0)process.env[line.slice(0,eq)]=line.slice(eq+1);}
 for(const phase of ['create','reopen','locked','basic','unavailable','reopen']) {
  if (phase === 'locked') {
   const locked=spawnSync('gdbus',['call','--session','--dest','org.freedesktop.secrets','--object-path','/org/freedesktop/secrets','--method','org.freedesktop.Secret.Service.Lock',"['/org/freedesktop/secrets/collection/login']"],{encoding:'utf8',timeout:30000});
   assert.equal(locked.status,0,locked.stderr);
   const state=spawnSync('gdbus',['call','--session','--dest','org.freedesktop.secrets','--object-path','/org/freedesktop/secrets/collection/login','--method','org.freedesktop.DBus.Properties.Get','org.freedesktop.Secret.Collection','Locked'],{encoding:'utf8',timeout:30000});
   assert.match(state.stdout,/true/, 'test keyring really locked');
  }
  if(phase==='basic') {
   const unlock=spawnSync('gnome-keyring-daemon',['--replace','--unlock','--components=secrets'],{input:'temporary-test-password\n',encoding:'utf8',timeout:30000});
   assert.equal(unlock.status,0,unlock.stderr);
   for(const line of unlock.stdout.split('\n')){const eq=line.indexOf('=');if(eq>0)process.env[line.slice(0,eq)]=line.slice(eq+1);}
   const state=spawnSync('gdbus',['call','--session','--dest','org.freedesktop.secrets','--object-path','/org/freedesktop/secrets/collection/login','--method','org.freedesktop.DBus.Properties.Get','org.freedesktop.Secret.Collection','Locked'],{encoding:'utf8',timeout:30000});
   assert.match(state.stdout,/false/,'test keyring unlocked before recovery');
  }
  const env=phase==='unavailable'?{...process.env,DBUS_SESSION_BUS_ADDRESS:'unix:path='+path.join(scratch,'missing-bus')}:process.env;
  const result=spawnSync(path.join(root,'node_modules/electron/dist/electron'),[path.join(root,'scripts/smoke-linux-keys.js'),phase,scratch,'--disable-gpu','--password-store='+ (phase==='basic'?'basic':'gnome-libsecret'),'--user-data-dir='+path.join(scratch,'profile')],{env,encoding:'utf8',timeout:90000,killSignal:'SIGKILL'});
  process.stdout.write((result.stdout||'')+(result.stderr||''));assert.equal(result.status,0,phase+' failed');
 }
 wm.kill();
}
