'use strict';
// Production GUI host/trust store and real runtime protocol, with synthetic provider
// responses and a native-dialog stub. No network or system Keychain is used.
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { EngineClient } = require('../src/main/engineClient');
const { Vault } = require('../src/main/vault');
const { VaultHost } = require('../src/main/vaultHost');
const { VaultIndex } = require('../src/main/vaultIndex');
const { SkillTrust } = require('../src/main/skillTrust');
const source = process.env.INTEGRA_RUNTIME_SOURCE || path.resolve(__dirname, '../../Experimental Harness');
const python = process.env.INTEGRA_TEST_PYTHON || path.join(source, '.venv/bin/python');
const script = `
import sys
from integra_runtime import server
from integra_runtime.engine import Session
from integra_runtime.config import RuntimeConfig
from integra_runtime.providers import StubProvider, Response, ToolCall
class FixtureSession(Session):
    def __init__(self,*args,**kw):
        def provider(config, **options):
            # Direct creation deliberately skips use_skill; it must still request review.
            return StubProvider(Response(tool_calls=[ToolCall('c','create_from_template',{
                'skill':'fixture','properties':{'title':'Generated'},'edition_note':'',
                'text':{'written':'Synthetic fixture body'}})]),Response(text='Ready for review.'))
        kw['provider_factory']=provider
        super().__init__(*args,**kw)
server.Session=FixtureSession
server.Server(sys.stdin,sys.stdout,RuntimeConfig(verifier='rules',meaning_search=False)).serve()
`;
async function main() {
  if (!fsSync.existsSync(python)) throw new Error('Set INTEGRA_RUNTIME_SOURCE and INTEGRA_TEST_PYTHON for the source integration fixture');
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-skill-protocol-'));
  const vault = new Vault(); let client;
  try {
    const root = path.join(scratch, 'vault'); await fs.mkdir(path.join(root, 'Integra/Skills'), { recursive: true });
    await fs.writeFile(path.join(root, 'Integra/Skills/Fixture.md'), '---\nintegra_skill: fixture\ndescription: UNREVIEWED_DIRECTIVE\ntemplate: Template.md\ninstructions: Instructions.md\n---\nFixture skill');
    await fs.writeFile(path.join(root, 'Template.md'), '---\ntitle:\n---\n# TITLE\n');
    await fs.writeFile(path.join(root, 'Instructions.md'), 'Fixture instructions');
    await vault.open(root);
    const host = new VaultHost(vault, new VaultIndex(vault)), store = new SkillTrust(path.join(scratch, 'private/trust.json'));
    let dialogs = 0, allow = false, proposals = [], complete;
    const dialog = { showMessageBox: async (_window, options) => { dialogs++; assert.match(options.detail, /Fixture instructions/); return { response: allow ? 1 : 0 }; } };
    client = new EngineClient([python, '-c', script], {
      env: { PYTHONPATH: path.join(source, 'src'), INTEGRA_CREDENTIAL_BINDINGS: '{}', INTEGRA_PRIVATE_PATHS: JSON.stringify([path.join(scratch, 'private')]) },
      onEvent: event => { if (event.type === 'proposal') proposals.push(event); if (event.type === 'done') complete?.(event); },
      onHost: msg => msg.name === 'permission.request' ? store.approve(msg.arguments, host, dialog, {}) : host.handle(msg.name, msg.arguments),
    });
    const hello = await client.hello(); host.skillReview = hello.capabilities.includes('skill_revision_trust');
    const opened = await client.request('session.open', { vault: root, settings: { verifier: 'rules', meaning_search: false },
      capabilities: ['vault.search', 'vault.read', 'vault.apply', 'vault.list', 'vault.grep', 'permission.request'] });
    const turn = async () => {
      let timer;
      const done = new Promise((resolve, reject) => { complete = resolve; timer = setTimeout(() => reject(new Error('Fixture turn timed out')), 15000); });
      try { await client.request('turn', { session_id: opened.session_id, message: 'Use fixture to create a note' }); await done; }
      finally { clearTimeout(timer); complete = null; }
    };
    await turn(); assert.equal(dialogs, 1); assert.equal(proposals.length, 0, 'denied review created a proposal');
    allow = true; await turn(); assert.equal(dialogs, 2); assert.equal(proposals.length, 1);
    await turn(); assert.equal(dialogs, 2, 'unchanged revisions prompted again'); assert.equal(proposals.length, 2);
    await fs.writeFile(path.join(root, 'Instructions.md'), 'Fixture instructions, changed');
    await turn(); assert.equal(dialogs, 3); assert.equal(proposals.length, 3);
    assert.equal(await fs.stat(path.join(root, 'Generated.md')).then(() => true, () => false), false, 'proposal wrote without acceptance');
    console.log('Skill trust protocol smoke passed: denied direct call, full dependency review, cached approval, revision invalidation, no unaccepted writes.');
  } finally { client?.close({ silent: true }); await vault.close(); await fs.rm(scratch, { recursive: true, force: true }); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
