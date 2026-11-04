import assert from 'node:assert/strict';
import test from 'node:test';
import { RUNES, createRun, enterRune, defeatEnemy, claimRune, damage, tickRun, saveRun, win } from '../../../examples/echo-forge/state.js';

test('пять боёв, однократная выдача рун, победа', () => {
	const run = createRun();
	assert.equal(enterRune(run, 0), false);
	run.phase = 'playing';
	assert.equal(win(run), false);
	for (let i = 0; i < RUNES.length; i++) {
		assert.ok(enterRune(run, i));
		assert.equal(enterRune(run, (i + 1) % 5), false);
		assert.equal(claimRune(run, i), false);
		for (let j = 0; j < RUNES[i].enemies; j++) assert.ok(defeatEnemy(run));
		assert.equal(defeatEnemy(run), false);
		assert.ok(claimRune(run, i));
		assert.equal(claimRune(run, i), false);
	}
	assert.ok(win(run));
	assert.equal(run.kills, 15);
	assert.equal(damage(run, 100), false);
});
test('пауза останавливает таймеры, урон ограничен, смерть окончательна', () => {
	const run = createRun(); run.phase = 'playing';
	assert.ok(damage(run, 12)); assert.equal(damage(run, 12), false);
	run.phase = 'paused'; tickRun(run, 10);
	assert.equal(run.elapsed, 0); assert.equal(run.hurtCooldown, 0.85);
	run.phase = 'playing'; tickRun(run, 1); assert.ok(damage(run, 100));
	assert.equal(run.phase, 'dead'); assert.equal(run.health, 0);
	assert.equal(enterRune(run, 0), false);
});
test('сохранение валидирует руны и не возобновляет незаконченный бой', () => {
	const run = createRun({ version: 1, claimed: [0, 0, 4, -1, 5, '2', null, 1.5] });
	assert.deepEqual(run.claimed, [0, 4]);
	assert.deepEqual(createRun(saveRun(run)).claimed, [0, 4]);
	assert.equal(run.active, -1); assert.equal(run.health, 100);
	assert.deepEqual(createRun({ version: 9, claimed: [1] }).claimed, []);
});
