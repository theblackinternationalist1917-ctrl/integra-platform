'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { desktopSelection, installableSuites } = require('../src/main/desktopEditions');
const { pinDesktopSuite } = require('../src/main/desktopSuiteRelease');
const { runtimeModules, shipped, verifyLinks } = require('./package-common');
const pkg = require('../package.json');
const root = path.resolve(__dirname, '..');

function stageEdition(name, destination) {
  const selected = desktopSelection(name);
  const included = new Set(selected.flatMap(module => module.entries));
  const excluded = new Set(desktopSelection('full').flatMap(module => module.entries)
    .filter(file => !included.has(file)).map(file => path.join(root, 'src', 'renderer', 'js', file)));
  const modules = runtimeModules();
  fs.mkdirSync(destination);
  for (const name of ['src', 'assets', 'plugins']) {
    fs.cpSync(path.join(root, name), path.join(destination, name), {
      recursive: true,
      filter: file => shipped(file) && !excluded.has(file),
    });
  }
  const dependencies = {};
  for (const module of modules) {
    const source = path.join(root, 'node_modules', module);
    const target = path.join(destination, 'node_modules', module);
    dependencies[module] = require(path.join(source, 'package.json')).version;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(source, target, { recursive: true, verbatimSymlinks: true });
  }
  const { version, productName, description, license, main } = pkg;
  const rendererDir = path.join(root, 'src', 'renderer');
  const integraSuitePins = Object.fromEntries(installableSuites.map(suite => [suite, pinDesktopSuite(rendererDir, suite)]));
  const manifest = { name: 'integra-desktop', version, productName, description, license, main,
    integraEdition: name, integraSuitePins, dependencies };
  fs.writeFileSync(path.join(destination, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  verifyLinks(destination, fs.realpathSync(destination));
}

if (require.main === module) {
  const [edition, destination] = process.argv.slice(2);
  if (!edition || !destination) throw new Error('Usage: node scripts/stage-edition.js <edition> <new-directory>');
  stageEdition(edition, path.resolve(destination));
}

module.exports = { stageEdition };
