import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPhotos, nextUnsent, opensAdded, removePhoto } from '../public/queue.js';

const f = (name: string, size = 1, lastModified = 1) => ({ name, size, lastModified });

test('addPhotos: one at a time ends like all at once', () => {
  const [a, b, c] = [f('a.jpg'), f('b.jpg'), f('c.jpg')];
  const oneByOne = [a, b, c].reduce((q, x) => addPhotos(q, [x]).queue, [] as ReturnType<typeof f>[]);
  assert.deepEqual(oneByOne, addPhotos([], [a, b, c]).queue);
});

test('addPhotos: same name, size and date is left out, also within one batch', () => {
  const queue = [f('a.jpg')];
  const r = addPhotos(queue, [f('a.jpg'), f('b.jpg'), f('b.jpg'), f('a.jpg', 2), f('a.jpg', 1, 2)]);
  assert.deepEqual(r.added, [f('b.jpg'), f('a.jpg', 2), f('a.jpg', 1, 2)]);
  assert.deepEqual(r.repeated, [f('a.jpg'), f('b.jpg')]);
  assert.equal(r.queue.length, 4);
  assert.equal(queue.length, 1);
});

test('opensAdded: never over an open photo; yes when there is nothing left to do', () => {
  assert.equal(opensAdded(0, -1, false), true);
  assert.equal(opensAdded(1, 0, false), false);
  assert.equal(opensAdded(2, 0, true), false);
  assert.equal(opensAdded(2, 1, true), true);
  assert.equal(opensAdded(2, 2, false), true);
});

test('removePhoto: the open photo stays open unless it is the one removed', () => {
  const q = ['a', 'b', 'c'];
  assert.deepEqual(removePhoto(q, 1, 0), { queue: ['b', 'c'], current: 0, reopen: false });
  assert.deepEqual(removePhoto(q, 1, 2), { queue: ['a', 'b'], current: 1, reopen: false });
  assert.deepEqual(removePhoto(q, 1, 1), { queue: ['a', 'c'], current: 1, reopen: true });
  assert.deepEqual(removePhoto(q, 3, 2), { queue: ['a', 'b'], current: 2, reopen: false });
  assert.deepEqual(removePhoto(['a'], 0, 0), { queue: [], current: 0, reopen: true });
});

test('nextUnsent: after a removal the photo before the removed one counts', () => {
  const sent = (f: string) => f === 'c';
  // [a, b, c] with b open and removed: [a, c], and `current` steps back to a.
  assert.equal(nextUnsent(['a', 'c'], 0, sent, true), 0);
  // Moving on never picks the open photo again.
  assert.equal(nextUnsent(['a', 'c'], 0, sent), -1);
  assert.equal(nextUnsent(['a', 'b', 'c'], 2, sent), 0);
  assert.equal(nextUnsent(['a'], -1, sent, true), 0);
});
