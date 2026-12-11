'use strict';
// Disposable key store and X11/Wayland desktop. Usage: node scripts/linux-smoke-session.js <test-root> <app> <script>
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
if (process.argv[2] !== '--inner') {
 const [directory, app, script] = process.argv.slice(2), root=path.resolve(directory), scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-linux-desktop-'));
 assert.ok(app && script, 'Usage: <test-root> <app> <script>');
 fs.mkdirSync(path.join(scratch,'run'),{mode:0o700});
 const env = { ...process.env, HOME: scratch, XDG_CONFIG_HOME: path.join(scratch,'.config'), XDG_DATA_HOME: path.join(scratch,'.local/share'), XDG_RUNTIME_DIR: path.join(scratch,'run'), INTEGRA_APP: app, INTEGRA_SMOKE_WAIT_MS:'120000' };
 delete env.GNOME_KEYRING_CONTROL; delete env.SSH_AUTH_SOCK;
 try {
  const result = spawnSync('xvfb-run',['-a','dbus-run-session',process.execPath,__filename,'--inner',root,script],{env,stdio:'inherit',timeout:process.env.INTEGRA_SMOKE_LOCAL_DIR?1200000:600000,killSignal:'SIGKILL'});
  assert.equal(result.status,0,result.error?.message);
 } finally { fs.rmSync(scratch,{recursive:true,force:true}); }
} else {
 const [root, script] = process.argv.slice(3);
 const help = process.env.INTEGRA_SMOKE_WAYLAND ? spawnSync('weston',['--help'],{encoding:'utf8'}) : {};
 const pixman = (String(help.stdout || '')+String(help.stderr || '')).includes('--renderer=') ? '--renderer=pixman' : '--use-pixman';
 const desktop=process.env.INTEGRA_SMOKE_WAYLAND
  ? spawn('weston',['--backend='+(process.env.INTEGRA_SMOKE_WAYLAND_BACKEND || 'x11-backend.so'),pixman,'--width=1280','--height=1024','--log='+path.join(process.env.HOME,'weston.log'),'--socket=integra-wayland','--idle-time=0'],{stdio:'ignore'})
  : spawn('openbox',[],{stdio:'ignore'});
 if(process.env.INTEGRA_SMOKE_WAYLAND) {
  process.env.WAYLAND_DISPLAY='integra-wayland';
  for(let n=0;n<30 && !fs.existsSync(path.join(process.env.XDG_RUNTIME_DIR,'integra-wayland'));n++) spawnSync('sleep',['1']);
  assert.ok(fs.existsSync(path.join(process.env.XDG_RUNTIME_DIR,'integra-wayland')),'Wayland compositor started');
 }
 try {
  const keyring = spawnSync('gnome-keyring-daemon',['--unlock','--components=secrets'],{input:'temporary-test-password\n',encoding:'utf8',timeout:30000});
  assert.equal(keyring.status,0,keyring.stderr);
  for(const line of keyring.stdout.split('\n')) { const at=line.indexOf('='); if(at>0)process.env[line.slice(0,at)]=line.slice(at+1); }
  const result = spawnSync(process.execPath,[path.join(root,'scripts',script)],{cwd:root,env:process.env,stdio:'inherit',timeout:process.env.INTEGRA_SMOKE_LOCAL_DIR?1150000:550000,killSignal:'SIGKILL'});
  assert.equal(result.status,0,result.error?.message);
 } finally { desktop.kill(); }
}
