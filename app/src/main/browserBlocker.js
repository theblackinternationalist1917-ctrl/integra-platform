'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { FiltersEngine, Request } = require('@ghostery/adblocker');
const host = url => { try { return new URL(url).hostname; } catch { return ''; } };

function browserBlocker({ session, getURL, settingsPath, rules }) {
  const engine = FiltersEngine.parse(rules ?? ['ads.txt', 'tracking.txt', 'tracking-thirdparty.txt'].map(name => fs.readFileSync(path.join(__dirname, '../../assets/adblock', name), 'utf8')).join('\n'));
  let exceptions = [];
  try {
    const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    if (!Array.isArray(saved) || saved.some(h => typeof h !== 'string')) throw new Error('Invalid ad blocking settings');
    exceptions = saved;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let blocked = 0;
  const enabled = () => !exceptions.includes(host(getURL()));
  session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    const cancel = details.resourceType !== 'mainFrame' && enabled() && engine.match(Request.fromRawDetails({
      url: details.url, sourceUrl: getURL(), type: details.resourceType,
    })).match;
    if (cancel) blocked++;
    callback({ cancel: Boolean(cancel) });
  });
  return {
    state: () => ({ enabled: enabled(), blocked }),
    reset: () => { blocked = 0; },
    toggle() {
      const site = host(getURL());
      if (!site) throw new Error('Open a website to change its ad blocking');
      const next = enabled() ? [...exceptions, site] : exceptions.filter(h => h !== site);
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      fs.writeFileSync(settingsPath + '.tmp', JSON.stringify(next), { mode: 0o600 });
      fs.renameSync(settingsPath + '.tmp', settingsPath);
      exceptions = next;
    },
  };
}
module.exports = { browserBlocker };
