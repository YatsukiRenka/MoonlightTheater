import assert from 'node:assert/strict';
import test from 'node:test';
import {createCloudGalleryKeyStorage} from './cloud-gallery-key-storage.mjs';
import {importCloudGalleryKey} from './cloud-image-store.mjs';
import {createFakeIndexedDB} from '../images/image-history.test-support.mjs';

test('stores one structured-cloned non-extractable key record in its dedicated database', async t => {
  const fake = createFakeIndexedDB(t);
  const storage = createCloudGalleryKeyStorage();
  const key = await importCloudGalleryKey('remembered gallery passphrase');

  await storage.write(key);
  const restored = await storage.read();
  assert.equal(restored.algorithm.name, 'PBKDF2');
  assert.equal(restored.extractable, false);
  assert.deepEqual(fake.rows('moonlight-cloud-gallery-key', 'keys').map(({key: id, value}) => [id, value.id]), [['base', 'base']]);

  await storage.delete();
  assert.deepEqual(fake.rows('moonlight-cloud-gallery-key', 'keys'), []);
});
