import assert from 'node:assert/strict';
import { test } from 'node:test';

import { groupCodes, operatorCounts } from '../public/codes.js';

test('groupCodes: consecutive numbers become a range, gaps stay visible', () => {
  assert.deepEqual(
    groupCodes(['MOT-ALM-00160', 'MOT-ALM-00155', 'MOT-ALM-00156', 'MOT-ALM-00157']),
    ['MOT-ALM-00155–00157, 00160'],
  );
});

test('groupCodes: one entry per prefix, in order of first appearance', () => {
  assert.deepEqual(
    groupCodes(['MOT-ALM-00155', 'TSL-ALM-00012', 'MOT-ALM-00156', 'TSL-ALM-00013', 'MOT-ALM-00155']),
    ['MOT-ALM-00155–00156', 'TSL-ALM-00012–00013'],
  );
});

test('groupCodes: non-numeric tails are listed one by one', () => {
  assert.deepEqual(groupCodes(['OSM-w12', 'OSM-w11']), ['OSM-w11, w12']);
});

test('operatorCounts: most stations first, unknown operator last', () => {
  assert.deepEqual(
    operatorCounts([{ operator: 'Tesla' }, { operator: null }, { operator: 'Mobiletric' }, { operator: 'Mobiletric' }, { operator: null }, { operator: null }]),
    [{ name: 'Mobiletric', n: 2 }, { name: 'Tesla', n: 1 }, { name: null, n: 3 }],
  );
});
