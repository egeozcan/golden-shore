import assert from 'node:assert/strict';
import test from 'node:test';
import { DataUtils } from 'three';
import { encodeHalf } from '../src/engine/FieldTexture.ts';

test('field textures preserve every finite half value and round halfway to even', () => {
  for (let bits = 0; bits < 0x7c00; bits++) {
    const value = DataUtils.fromHalfFloat(bits);
    assert.equal(encodeHalf(value), bits);
    assert.equal(encodeHalf(-value), bits | 0x8000);
    if (bits === 0x7bff) break;
    const midpoint = (value + DataUtils.fromHalfFloat(bits + 1)) / 2;
    const rounded = bits + (bits & 1);
    assert.equal(encodeHalf(midpoint), rounded);
    assert.equal(encodeHalf(-midpoint), rounded | 0x8000);
  }
  assert.equal(encodeHalf(1e6), 0x7bff);
});
