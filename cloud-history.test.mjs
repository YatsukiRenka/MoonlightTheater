import assert from 'node:assert/strict';
import test from 'node:test';
import {createCloudHistory} from './cloud-history.mjs';

test('disabling sync in another tab stops queued uploads before and after making renditions', async () => {
  let setting = null;
  const events = new EventTarget();
  const storage = {
    getItem: () => setting,
    setItem(key, value) {
      setting = value;
      events.dispatchEvent(Object.assign(new Event('storage'), {key, storageArea: storage}));
    },
  };
  let started;
  const renditionsStarted = new Promise(resolve => { started = resolve; });
  let finish;
  const renditions = new Promise(resolve => { finish = resolve; });
  const sent = [];
  const makeStore = () => ({
    probePassword: async () => 'empty',
    async putBatch(record) { sent.push(record.id); return {manifestId: record.id}; },
  });
  const tabA = createCloudHistory({storage, events, makeStore});
  const tabB = createCloudHistory({storage, events, makeStore, async makeRenditions() {
    started();
    return renditions;
  }});
  await tabA.configure({enabled: true, interval: 15});
  await tabB.unlock({}, 'example passphrase', 'example passphrase');
  const settingsSeen = [];
  tabB.onSettingsChange(() => settingsSeen.push([tabB.enabled, tabB.interval]));
  const queued = tabB.prepareUpload();
  const preparing = queued({id: 'making-renditions', images: [new Blob(['image'])]});
  await renditionsStarted;

  await tabA.configure({enabled: false, interval: 20});
  await assert.rejects(queued({id: 'waiting', images: []}), {code: 'cloud-sync-disabled'});
  await tabA.configure({enabled: true, interval: 20});
  finish({thumbnail: new Blob(['thumbnail'])});
  await assert.rejects(preparing, {code: 'cloud-sync-disabled'});
  await assert.rejects(queued({id: 'old-consent', images: []}), {code: 'cloud-sync-disabled'});
  assert.deepEqual(sent, []);
  assert.deepEqual(settingsSeen, [[false, 20], [true, 20]]);

  const currentUpload = tabB.prepareUpload();
  await tabA.configure({interval: 30});
  await currentUpload({id: 'new-consent', images: []});
  assert.deepEqual(sent, ['new-consent']);
  await Promise.all([tabA.configure({enabled: false}), tabB.configure({interval: 45})]);
  assert.equal(tabB.enabled, false);
  assert.equal(tabB.interval, 45);
});
