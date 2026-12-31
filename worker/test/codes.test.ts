import assert from 'node:assert/strict';
import { test } from 'node:test';

import { operatorCounts } from '../public/codes.js';

test('operatorCounts: most stations first, unknown operator last', () => {
  assert.deepEqual(
    operatorCounts([{ operator: 'Tesla' }, { operator: null }, { operator: 'Mobiletric' }, { operator: 'Mobiletric' }, { operator: null }, { operator: null }]),
    [{ name: 'Mobiletric', n: 2 }, { name: 'Tesla', n: 1 }, { name: null, n: 3 }],
  );
});
