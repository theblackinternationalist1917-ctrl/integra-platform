'use strict';
const path = require('node:path');
const { readPrivateJson, writePrivateJson } = require('./privateFile');
const { readRotation, openRotation, keyCheck, rotationId, encodeRotation } = require('./members');
const { follows } = require('./rotationState');
const keys = require('./keys');
/** Run inside the service's per-vault queue. Record is the durable rotation intent;
 * restart can finish every boundary between it, the secret store and the live key. */
async function moveOn(service, id, { key, epoch, parsed }) {
  const live = service.open.get(id), secret = await service.secrets.vault(id);
  if (!live || !secret) return;
  const shared = live.shared;
  if (epoch < secret.epoch) return;
  if (epoch === secret.epoch && !secret.key.equals(key)) {
    await shared.onRotate(encodeRotation(parsed));
    throw new Error('Conflicting keys at the same vault epoch');
  }
  if (epoch > shared.epoch) follows(shared, parsed);
  if (keyCheck(key) !== parsed.record.check) throw new Error('Invalid saved rotation key');
  await shared.saveRotation(parsed);
  if (epoch > secret.epoch) {
    const previous = [...(secret.previous || []), { epoch: secret.epoch, key: secret.key }];
    await service.secrets.setVault(id, { ...secret, key, epoch, previous });
  }
  await shared.applyRotation({ key, epoch, parsed, persisted: true });
  live.swarm.join(keys.topicFor(key));
  service.notices.delete(id); service.emit('changed', id);
}
async function finishPending(service, id) {
  const live = service.open.get(id);
  if (!live || live.shared.authorityConflict || live.shared.disabled) return;
  const shared = live.shared;
  const saved = await readPrivateJson(path.join(shared.dataDir, id, 'rotation.json'), 'saved vault key change', 8 * 1024 * 1024);
  if (!saved.payload) return;
  const parsed = readRotation(Buffer.from(saved.payload, 'base64'), shared.adminPublicKey, id, require('./delegation').authority(shared));
  if (parsed.record.epoch < shared.epoch) return;
  const settled = await readPrivateJson(path.join(shared.dataDir, id, 'rotation-settled.json'), 'completed vault key change');
  if (parsed.record.epoch === shared.epoch && keyCheck(shared.key) === parsed.record.check && settled.rotation === rotationId(parsed)) return;
  const secret = await service.secrets.vault(id);
  const key = secret?.epoch === parsed.record.epoch && keyCheck(secret.key) === parsed.record.check ? secret.key : openRotation(parsed, live.device);
  if (!key) throw new Error('The saved key change needs a member to provide this device’s key');
  await moveOn(service, id, { key, epoch: parsed.record.epoch, parsed });
  await finalize(service, id, parsed);
}
async function finalize(service, id, parsed) {
  const live = service.open.get(id), shared = live?.shared;
  if (!shared || shared.epoch !== parsed.record.epoch || !shared.rotation || rotationId(shared.rotation) !== rotationId(parsed)) return;
  const file = path.join(shared.dataDir, id, 'rotation-settled.json');
  if ((await readPrivateJson(file, 'completed vault key change')).rotation === rotationId(parsed)) return;
  const secret = await service.secrets.vault(id);
  if (secret?.adminSecretKey) {
    if (!shared.permissions.ready) await shared.runtime.activate();
    await require('./servicePermissions').clearAdministrators(service, id, parsed.record.removed);
  }
  await writePrivateJson(file, { rotation: rotationId(parsed) });
}
module.exports = { moveOn, finishPending, finalize };
