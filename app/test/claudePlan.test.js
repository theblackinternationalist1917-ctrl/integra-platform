'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {inference,unpack,environment,runClaude}=require('../src/main/claudePlan');
test('Claude subscription inference has no native tools, hooks, MCP or transcript persistence',()=>{
 const args={model:'sonnet',messages:[{role:'user',content:'Only this question'}],tools:[{type:'function',function:{name:'read_note',parameters:{type:'object'}}}]};const plan=inference(args);
 for(const flag of ['--restricted','--no-session-persistence','--strict-mcp-config'])assert.equal(plan.args.includes(flag),true);
 assert.equal(plan.args.includes('--bare'),false,'--bare ignores subscription sign-in');
 assert.equal(plan.args[plan.args.indexOf('--tools')+1],'');assert.equal(plan.args[plan.args.indexOf('--setting-sources')+1],'');assert.equal(plan.args[plan.args.indexOf('--mcp-config')+1],'{"mcpServers":{}}');assert.equal(plan.input.includes('Only this question'),true);
 const env=environment();assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC,'1');assert.equal(env.ANTHROPIC_API_KEY,undefined);assert.equal(env.OPENAI_API_KEY,undefined);
 const result=unpack({subtype:'success',structured_output:{text:'',tool_calls:[{name:'read_note',arguments:{path:'Plan.md'}}]}},args);assert.equal(result.tool_calls[0].name,'read_note');
 assert.throws(()=>unpack({subtype:'success',structured_output:{text:'',tool_calls:[{name:'Bash',arguments:{command:'anything'}}]}},args),/invalid/);
});
test('Claude subprocess uses an empty private working directory, stdin, and cleans up',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'integra-claude-test-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const fixture=path.join(dir,'runtime.cjs');
 await fs.writeFile(fixture,"let text='';process.stdin.on('data',b=>text+=b);process.stdin.on('end',()=>console.log(JSON.stringify({text,files:require('node:fs').readdirSync(process.cwd()),telemetry:process.env.DISABLE_TELEMETRY,api:process.env.ANTHROPIC_API_KEY||null}))); ");
 const result=await runClaude({binary:process.execPath,args:[fixture],input:'Question',directory:path.join(dir,'work')});assert.equal(result.text,'Question');assert.deepEqual(result.files,[]);assert.equal(result.telemetry,'1');assert.equal(result.api,null);assert.deepEqual(await fs.readdir(path.join(dir,'work')),[]);
});
