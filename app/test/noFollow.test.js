'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { constants } = require('node:fs');
const { openNoFollow } = require('../src/main/noFollow');

for (const platform of [process.platform, 'win32']) {
  test(`a link at the final component is refused (${platform === 'win32' ? 'the Windows check' : 'O_NOFOLLOW'})`,
    async t => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integra-nofollow-'));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      fs.writeFileSync(path.join(dir, 'real.json'), '{}');
      fs.symlinkSync(path.join(dir, 'real.json'), path.join(dir, 'link.json'));
      fs.symlinkSync(path.join(dir, 'missing.json'), path.join(dir, 'dangling.json'));
      const handle = await openNoFollow(path.join(dir, 'real.json'), constants.O_RDONLY, undefined, platform);
      await handle.close();
      await assert.rejects(openNoFollow(path.join(dir, 'link.json'), constants.O_RDONLY, undefined, platform), { code: 'ELOOP' });
      await assert.rejects(openNoFollow(path.join(dir, 'dangling.json'), constants.O_RDONLY, undefined, platform), { code: 'ELOOP' });
      await assert.rejects(openNoFollow(path.join(dir, 'none.json'), constants.O_RDONLY, undefined, platform), { code: 'ENOENT' });
    });
}
