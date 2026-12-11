'use strict';

const entries = {
  productivity: ['goalsSetup.js'],
  community: ['networkSetup.js', 'communitySetup.js'],
  atlas: ['atlasSetup.js'],
  browser: ['browserView.js'],
  news: ['newsSetup.js'],
};
const editions = {
  full: Object.keys(entries),
  productivity: ['productivity'],
  community: ['community'],
};

function desktopSelection(name) {
  if (!Object.hasOwn(editions, name)) throw new Error('Unknown desktop edition: ' + name);
  return editions[name].map(id => ({ id, entries: entries[id] }));
}

const installableSuites = ['productivity', 'community'];
function desktopSuite(id) {
  if (!installableSuites.includes(id)) throw new Error('Unknown installable desktop suite: ' + id);
  return { id, entries: entries[id] };
}

module.exports = { desktopSelection, desktopSuite, installableSuites };
