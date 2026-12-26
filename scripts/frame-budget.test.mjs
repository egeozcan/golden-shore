import assert from 'node:assert/strict';
import test from 'node:test';
import { FrameBudget } from '../src/engine/FrameBudget.ts';

function play(budget, hz, seconds) {
  for (let i = 0; i < hz * seconds; i++) budget.observe(1 / hz);
}

test('normal 60–120 Hz play, one slow frame and a background pause preserve full resolution', () => {
  const budget = new FrameBudget();
  play(budget, 120, 1);
  assert.equal(Math.round(budget.fps), 120);
  budget.observe(0.18);
  play(budget, 60, 2);
  budget.observe(2.5);
  play(budget, 60, 1);
  assert.equal(budget.scale, 1);
  assert.equal(Math.round(budget.fps), 60);
});

test('sustained misses lower the render scale in bounded steps and stable play recovers it slowly', () => {
  const budget = new FrameBudget();
  play(budget, 30, 1);
  assert.equal(budget.scale, 0.875);
  play(budget, 30, 5);
  assert.equal(budget.scale, 0.625);
  play(budget, 60, 4);
  assert.equal(budget.scale, 0.625);
  play(budget, 60, 22);
  assert.equal(budget.scale, 1);
});

test('a failed attempt at a higher resolution backs off before retrying', () => {
  const budget = new FrameBudget();
  play(budget, 45, 1);
  play(budget, 60, 8);
  assert.equal(budget.scale, 1);
  play(budget, 45, 1);
  play(budget, 60, 8);
  assert.equal(budget.scale, 0.875);
  play(budget, 60, 8);
  assert.equal(budget.scale, 1);
});

test('a brief startup stall that has already recovered does not lower resolution', () => {
  const budget = new FrameBudget();
  // Six initial slow draws followed by 0.7 seconds of steady play.
  for (let frame = 0; frame < 6; frame++) budget.observe(0.05);
  for (let frame = 0; frame < 42; frame++) budget.observe(1 / 60);
  assert.equal(Math.round(budget.fps), 48);
  assert.equal(budget.scale, 1);
  play(budget, 30, 1);
  assert.equal(budget.scale, 0.875);
});
