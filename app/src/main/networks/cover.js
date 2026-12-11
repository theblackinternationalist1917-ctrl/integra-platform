'use strict';
const fs = require('node:fs/promises');
const { nativeImage } = require('electron');
// The selected image becomes part of the signed network profile, so it travels with the network.
async function changeCover({ networks, id, input, dialog, window }) {
  const state = await networks.state(id);
  if (!state.canManage || state.blocked) throw new Error('Only a network administrator can change its cover');
  if (!input || input.revision !== state.profile.revision) throw new Error('Network settings changed; reload before saving');
  let cover = '';
  if (!input.reset) {
    const picked = await dialog.showOpenDialog(window, { title: 'Choose overview cover', properties: ['openFile'], filters: [{ name: 'Cover image', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
    if (picked.canceled || !picked.filePaths[0]) return false;
    if ((await fs.stat(picked.filePaths[0])).size > 15 * 1024 ** 2) throw new Error('Choose an image smaller than 15 MB');
    let image = nativeImage.createFromBuffer(await fs.readFile(picked.filePaths[0]));
    if (image.isEmpty()) throw new Error('Choose a valid image');
    const { width, height } = image.getSize(), scale = Math.min(1, 1200 / width, 1600 / height);
    image = image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' });
    cover = `data:image/jpeg;base64,${image.toJPEG(85).toString('base64')}`;
    if (cover.length > 2 * 1024 ** 2) throw new Error('Choose a smaller cover image');
  }
  await networks.configure(id, { ...state.profile, cover, revision: input.revision });
  return true;
}
module.exports = { changeCover };
