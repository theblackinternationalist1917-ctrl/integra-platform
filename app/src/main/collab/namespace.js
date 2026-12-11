'use strict';
const { cleanPath, pathKey, portablePath, portableFolder } = require('./paths');
const { suffixedPath } = require('./portablePaths');
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
/** Policy 2 derives one portable tree from both legacy and current metadata. */
function namespace(files, folders = []) {
  const directoryNames = new Map(), groups = new Map(), directories = new Map(), folderPaths = new Map();
  const reserve = name => {
    const parts = name.split('/');
    for (let n = 1; n <= parts.length; n++) {
      const rel = parts.slice(0, n).join('/'), key = pathKey(rel), old = directoryNames.get(key);
      if (!old || compare(rel, old) < 0) directoryNames.set(key, rel);
    }
  };
  for (const raw of folders) reserve(portableFolder(raw));
  for (const [, entry] of files) {
    const rel = portablePath(entry.path), slash = rel.lastIndexOf('/');
    if (slash >= 0) reserve(rel.slice(0, slash));
  }
  // Every segment's spelling is selected once, even when Linux held both Foo/ and foo/.
  const directory = raw => {
    const rel = portableFolder(raw), parts = rel.split('/'), result = [];
    for (let n = 1; n <= parts.length; n++) result.push(directoryNames.get(pathKey(parts.slice(0, n).join('/')))?.split('/').at(-1) || parts[n - 1]);
    return result.join('/');
  };
  for (const raw of directoryNames.values()) directories.set(pathKey(raw), directory(raw));
  for (const raw of folders) folderPaths.set(raw, directory(raw));
  for (const [id, entry] of files) {
    const portable = portablePath(entry.path), slash = portable.lastIndexOf('/');
    const rel = slash < 0 ? portable : `${directory(portable.slice(0, slash))}/${portable.slice(slash + 1)}`;
    const key = pathKey(rel); if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push([id, rel, entry.originalPath || entry.path]);
  }
  const taken = new Set([...directories.keys(), ...groups.keys()]), layout = new Map(), conflicts = new Map();
  for (const [key, group] of [...groups].sort(([a], [b]) => compare(a, b))) {
    group.sort(([a], [b]) => compare(a, b)); let n = 2;
    for (let i = 0; i < group.length; i++) {
      const [id, rel, original] = group[i]; let chosen = rel;
      if (i || directories.has(key)) {
        do {
          chosen = suffixedPath(rel, n++);
          if (!cleanPath(chosen)) chosen = `Shared conflicts/${id} (${n})${rel.slice(rel.lastIndexOf('.'))}`;
        } while (taken.has(pathKey(chosen)));
      }
      const slash = chosen.lastIndexOf('/');
      if (slash >= 0) {
        const parent = chosen.slice(0, slash);
        for (let at = parent.indexOf('/'); at >= 0; at = parent.indexOf('/', at + 1)) directories.set(pathKey(parent.slice(0, at)), parent.slice(0, at));
        directories.set(pathKey(parent), parent);
      }
      if (chosen !== original) conflicts.set(id, { original, path: chosen });
      taken.add(pathKey(chosen)); layout.set(id, chosen);
    }
  }
  return { files: layout, directories, folderPaths, directory, conflicts, pathVersion: 2 };
}
module.exports = { namespace };
