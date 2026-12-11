'use strict';
/*
 * Courses (goals/courses.js), offered to the window: the shelf, one course with this person's
 * progress, answers marked, lessons stepped through, practice submitted, and courses added — from
 * a file chosen in a system dialog (the page never names a path), or the sample that ships with
 * Integra so there is one to open on day one.
 */
const path = require('node:path');
const fs = require('node:fs/promises');
const { app, dialog, ipcMain } = require('electron');
const { CourseStore } = require('./goals/courses');
const { courseStudio } = require('./goals/courseStudio');
const { sendToWindow } = require('./windowEvents');

const SAMPLE = path.join(__dirname, 'goals', 'sampleCourse.json');

function registerCourses({ getWindow, engine, material, vault }) {
  const store = new CourseStore(app.getPath('userData'));
  // Staged writing shares the assistant's session, accounting and durable effect journal.
  const effect = (kind, input, work) => engine.effect('courses.' + kind, input, work);
  const writer = courseStudio({ engine, store, material, vault });
  const progress = text => sendToWindow(getWindow(), 'goals:progress', text);
  ipcMain.handle('courses:drafts', () => writer.list());
  ipcMain.handle('courses:prepare', (_e, input) => effect('prepare', {}, () => writer.prepare(input || {}, progress)));
  ipcMain.handle('courses:openDraft', (_e, id) => writer.open(String(id), progress));
  ipcMain.handle('courses:saveOutline', (_e, id, revision, outline, approved) => effect('saveOutline', { id }, () => writer.approve(String(id), revision, outline, approved)));
  ipcMain.handle('courses:resumeDraft', (_e, id) => effect('resumeDraft', { id }, () => writer.resume(String(id), progress)));
  ipcMain.handle('courses:discardDraft', (_e, id) => effect('discardDraft', { id }, () => writer.remove(String(id))));
  ipcMain.handle('courses:available', () => writer.available().catch((e) => ({ ok: false, reason: e.message })));
  ipcMain.handle('courses:write', (_e, input) => effect('write', {}, () => writer.write(input || {}, progress)));
  const str = (v) => String(v ?? '');
  ipcMain.handle('courses:list', () => store.list());
  ipcMain.handle('courses:open', (_e, id) => store.open(str(id)));
  ipcMain.handle('courses:check', (_e, id, qid, response) => effect('check', { args: [str(id), str(qid), response] }, () => store.check(str(id), str(qid), response)));
  ipcMain.handle('courses:step', (_e, id, itemId, index, done) => effect('step', { args: [str(id), str(itemId), Number(index) || 0, done === true] }, () => store.step(str(id), str(itemId), Number(index) || 0, done === true)));
  ipcMain.handle('courses:submit', (_e, id, itemId, answers) => effect('submit', { args: [str(id), str(itemId), answers && typeof answers === 'object' ? answers : {}] }, () => store.submit(str(id), str(itemId), answers && typeof answers === 'object' ? answers : {})));
  ipcMain.handle('courses:remove', (_e, id) => effect('remove', { args: [str(id)] }, () => store.remove(str(id))));
  ipcMain.handle('courses:addSample', async () => effect('addSample', {}, async () => store.add(JSON.parse(await fs.readFile(SAMPLE, 'utf8')))));
  ipcMain.handle('courses:full', (_e, id) => store.full(str(id)));
  ipcMain.handle('courses:cut', (_e, id, cuts) => effect('cut', { args: [str(id), cuts] }, () => store.cut(str(id), cuts)));
  ipcMain.handle('courses:reviseReference', (_e, id, change) => effect('reviseReference', { id: str(id) }, () => store.reviseReference(str(id), change || {})));
  ipcMain.handle('courses:approve', (_e, id) => effect('approve', { args: [str(id)] }, () => store.approve(str(id))));
  ipcMain.handle('courses:export', async (_e, id) => {
    const text = await store.exported(str(id));
    const title = JSON.parse(text).title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Course';
    const { canceled, filePath } = await dialog.showSaveDialog(getWindow(), {
      title: 'Share this course', buttonLabel: 'Save', defaultPath: path.join(app.getPath('documents'), `${title}.integracourse`),
      filters: [{ name: 'Integra course', extensions: ['integracourse'] }],
    });
    if (canceled || !filePath) return null;
    await effect('export', { id: str(id), path: filePath }, () => fs.writeFile(filePath, text));
    return { path: filePath };
  });
  ipcMain.handle('courses:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(getWindow(), {
      title: 'Open a course', buttonLabel: 'Add course', defaultPath: app.getPath('documents'),
      filters: [{ name: 'Integra course', extensions: ['integracourse', 'json'] }], properties: ['openFile'],
    });
    return canceled || !filePaths[0] ? null : effect('import', { path: filePaths[0] }, () => store.addFile(filePaths[0]));
  });
  return { store, available: () => writer.available() };
}

module.exports = { registerCourses };
