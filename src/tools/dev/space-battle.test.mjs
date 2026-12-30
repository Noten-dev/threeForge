import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBattle, planFormation, presets, turnTicks } from '../../../examples/space-benchmark/battle.js';
import { SaveStore } from '../../threeForge.js';

test('Space Benchmark • обе стороны одновременно меняют курс и завершают манёвр', () => {
	const sim = createBattle(10);
	planFormation(sim);
	const positions = sim.state.ships.map(s => s.x);
	assert.equal(sim.advance(999), 0);
	sim.enqueue({ id: 1, x: 8, z: -16 });
	sim.execute(turnTicks);
	sim.step();
	assert.ok(sim.state.ships.every((s, i) => s.x !== positions[i] && s.order.elapsed === 1));
	sim.step(999);
	assert.equal(sim.phase, 'planning');
	assert.equal(sim.tick, turnTicks);
	assert.equal(sim.state.ships[1].x, 8);
	assert.equal(sim.state.ships[1].z, -16);
});

test('Space Benchmark • снимок плана в SaveStore и одинаковый результат для 2, 30 и 144 Гц', () => {
	const store = new SaveStore({ game: 'tf-test', version: 1, validate: s => s.state.ships.length === 100 });
	const sim = createBattle(100);
	sim.step(23);
	planFormation(sim);
	const save = store.encode(sim.snapshot());
	sim.execute(turnTicks).step(turnTicks);
	for (const fps of [2, 30, 144]) {
		const b = createBattle(100);
		b.restore(store.decode(save)).execute(turnTicks);
		for (let i = 0; i < fps * 3; i++) b.advance(1 / fps);
		assert.deepEqual(b.snapshot(), sim.snapshot());
	}
});

test('Space Benchmark • стресс, 500 объектов и 30 минут модельного времени', () => {
	const sim = createBattle(presets.stress.ships);
	for (let i = 0; i < 600; i++) {
		planFormation(sim);
		sim.execute(turnTicks).step(turnTicks);
	}
	assert.equal(sim.time, 1800);
	assert.equal(sim.pending, 0);
	assert.ok(sim.state.ships.every(s => Number.isFinite(s.x + s.angle + s.z) && !s.order));
});
