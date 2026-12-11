'use strict';
/*
 * Skills as files, the way Claude Code keeps them: a folder per skill holding SKILL.md, whose
 * frontmatter gives its name and when to use it and whose body is the instructions.
 *
 *   all vaults   <app data>/skills/<name>/SKILL.md
 *   this vault   <vault>/.integra/skills/<name>/SKILL.md   (.integra is never shown in the file tree)
 *
 * The engine reads them through the `skills.read` host call; Settings → Skills edits them. Removing
 * a skill puts its folder in the system Trash, never deletes it.
 */
const fs = require('node:fs/promises'), path = require('node:path');
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

function parse(text, folder) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const props = {};
  if (m) for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s?(.*)$/.exec(line);
    if (!kv) continue;
    let value = kv[2].trim();
    if (/^".*"$/.test(value)) { try { value = JSON.parse(value); } catch { /* kept as written */ } }
    else if (/^'.*'$/.test(value)) value = value.slice(1, -1).replace(/''/g, "'");
    props[kv[1]] = value;
  }
  return { name: NAME.test(props.name || '') ? props.name : folder, description: String(props.description || '').trim(),
    body: (m ? text.slice(m[0].length) : text).trim() };
}

function render({ name, description, body }) {
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body.trim()}\n`;
}

/** A place skills live: a folder on disk (all vaults) or a folder inside the vault, sealed or not. */
function diskDrive(dir, trash) {
  return {
    async list() {
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch((e) => { if (e.code === 'ENOENT') return []; throw e; });
      return entries.map((e) => ({ name: e.name, isDirectory: e.isDirectory() }));
    },
    readText: (name) => fs.readFile(path.join(dir, name, 'SKILL.md'), 'utf8'),
    has: (name) => fs.access(path.join(dir, name, 'SKILL.md')).then(() => true, () => false),
    async write(name, text) { await fs.mkdir(path.join(dir, name), { recursive: true }); await fs.writeFile(path.join(dir, name, 'SKILL.md'), text, { mode: 0o600 }); },
    async remove(name) { const folder = path.join(dir, name); await fs.access(folder); await trash(folder); },
  };
}

function vaultDrive(vault, trash) {
  const base = '.integra/skills';
  return {
    list: () => vault.listDir(base),
    readText: async (name) => (await vault.readBytes(`${base}/${name}/SKILL.md`)).toString('utf8'),
    has: (name) => vault.exists(`${base}/${name}/SKILL.md`),
    async write(name, text) { await vault.mkdirp(`${base}/${name}`); await vault.writeBytes(`${base}/${name}/SKILL.md`, text); },
    async remove(name) {
      if (!(await vault.exists(`${base}/${name}`))) throw Object.assign(new Error('Unknown skill'), { code: 'ENOENT' });
      await vault.trash(`${base}/${name}`, trash);
    },
  };
}

class SkillFiles {
  constructor(appDir, trash) { this.appDir = appDir; this.trash = trash; }
  drive(vault, scope) {
    if (scope === 'app') return diskDrive(this.appDir, this.trash);
    if (scope === 'vault' && vault?.isOpen) return vaultDrive(vault, this.trash);
    throw new Error('Skill scope must be app or vault');
  }
  async read(drive, scope) {
    const out = [];
    for (const entry of await drive.list()) {
      if (!entry.isDirectory || !NAME.test(entry.name)) continue;
      let text;
      try { text = await drive.readText(entry.name); }
      catch (error) { if (error.code === 'ENOENT' || /not found/i.test(error.message)) continue; throw error; }
      const skill = parse(text, entry.name);
      if (skill.description && skill.body && skill.body.length <= 16000) out.push({ ...skill, name: entry.name, scope });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
  async list(vault) {
    const app = await this.read(this.drive(vault, 'app'), 'app');
    const here = vault?.isOpen ? await this.read(this.drive(vault, 'vault'), 'vault') : [];
    return { skills: [...app, ...here] };
  }
  /** Create or edit one. `previous` names the skill being edited, so a rename or move retires the old folder. */
  async save(vault, skill, previous = null) {
    const name = String(skill?.name || '').trim().toLowerCase();
    if (!NAME.test(name)) throw new Error('Name it with lowercase letters, numbers and dashes, e.g. summarize-notes');
    const description = String(skill.description || '').replace(/\s+/g, ' ').trim();
    if (!description || description.length > 500) throw new Error('Say when to use it, in up to 500 characters');
    const body = String(skill.body || '');
    if (!body.trim() || body.length > 16000) throw new Error('Write the instructions, up to 16,000 characters');
    const drive = this.drive(vault, skill.scope);
    const moving = previous && (previous.name !== name || previous.scope !== skill.scope);
    if ((moving || !previous) && await drive.has(name)) throw new Error(`A skill named ${name} already exists there`);
    await drive.write(name, render({ name, description, body }));
    if (moving) await this.remove(vault, previous);
    return this.list(vault);
  }
  async remove(vault, { name, scope }) {
    if (!NAME.test(name || '')) throw new Error('Unknown skill');
    await this.drive(vault, scope).remove(name);
    return this.list(vault);
  }
}

function registerSkills({ ipcMain, vault, appDir, trash }) {
  const files = new SkillFiles(appDir, trash);
  ipcMain.handle('assistant:skills', () => files.list(vault));
  ipcMain.handle('assistant:saveSkill', (_e, skill, previous) => files.save(vault, skill, previous));
  ipcMain.handle('assistant:removeSkill', (_e, skill) => files.remove(vault, skill));
  return { files, hostCalls: { 'skills.read': () => files.list(vault) } };
}

module.exports = { SkillFiles, registerSkills, parse, render };
