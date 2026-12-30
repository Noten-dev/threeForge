import test from 'node:test';
import assert from 'node:assert/strict';
import { SimulationWorker } from '../../threeForge.js';
import { createBackground } from '../../../examples/space-benchmark/background.js';
import { createBackgroundModel } from '../../../examples/space-benchmark/background-model.js';
import { createLinkedModel } from '../../../examples/space-benchmark/linked-model.js';

test('Зависимые события не теряются при объединении запросов и восстановлении на полпути', () => {
	for (const count of [10000,50000]) {
		const init = {count,seed:42,capture:90};
		const single = createLinkedModel(init);
		let mid;
		for (let i=1;i<=180;i++) {
			const result = single(i);
			if (i===90) mid = result.snapshot;
		}
		const expected = single(180);
		assert.ok(expected.events>mid.events && mid.events>0);
		assert.deepEqual(createLinkedModel(init)(180),expected);
		const restored = createLinkedModel({...init,snapshot:mid});
		mid.nodes.fill(0);
		assert.deepEqual(restored(180),expected);
		assert.throws(()=>restored(179));
		assert.throws(()=>createLinkedModel({...init,snapshot:{...mid,nodes:new Uint32Array(2)}}));
	}
});

function fakeWorker(t) {
	const original = globalThis.Worker;
	let current;
	globalThis.Worker = class {
		constructor() {
			this.messages = [];
			current = this;
		}
		postMessage(message) { this.messages.push(message); }
		reply(tick) { this.onmessage({ data: { tick, value: tick * 2, ms: 1 } }); }
		terminate() { this.stopped = true; }
	};
	t.after(() => {
		if (original === undefined) delete globalThis.Worker;
		else globalThis.Worker = original;
	});
	return () => current;
}

const options = { url: './test.js', init: { factor: 2 }, fallback: ({ factor }) => tick => tick * factor };

test('Worker coalesces outstanding ticks, initializes once and terminates cleanly', t => {
	const current = fakeWorker(t);
	const bridge = new SimulationWorker(options);
	t.after(() => bridge.dispose());
	const worker = current();
	for (let tick = 1; tick <= 50000; tick++) bridge.advanceTo(tick);
	assert.deepEqual(worker.messages, [{ tick: 1, init: options.init }]);
	assert.equal(bridge.stats.pending, 50000);
	worker.reply(1);
	assert.equal(bridge.stats.pending, 49999);
	assert.deepEqual(worker.messages[1], { tick: 50000 });
	worker.reply(50000);
	bridge.advanceTo(50000);
	assert.equal(worker.messages.length, 2);
	assert.deepEqual(bridge.stats, { status: 'worker', tick: 50000, pending: 0, value: 100000, ms: 1, error: null });
	assert.throws(() => bridge.advanceTo(2), RangeError);
	bridge.dispose();
	assert.ok(worker.stopped);
	assert.equal(worker.onmessage, null);
	assert.throws(() => bridge.advanceTo(50001), /завершён/);
});

test('Worker failure after prior successful work restarts fallback up to the latest tick', t => {
	const current = fakeWorker(t);
	const bridge = new SimulationWorker(options);
	t.after(() => bridge.dispose());
	bridge.advanceTo(5);
	current().reply(5);
	bridge.advanceTo(6).advanceTo(10);
	current().reply(2);
	assert.ok(current().stopped);
	assert.equal(bridge.stats.status, 'fallback');
	assert.equal(bridge.stats.tick, 10);
	assert.equal(bridge.stats.value, 20);
	assert.equal(bridge.stats.pending, 0);
	bridge.advanceTo(11);
	assert.equal(bridge.stats.value, 22);
});

test('Worker timeout does not leave a permanent backlog', async t => {
	const current = fakeWorker(t);
	const bridge = new SimulationWorker({ ...options, timeoutMs: 5 });
	t.after(() => bridge.dispose());
	bridge.advanceTo(4);
	await new Promise(resolve => setTimeout(resolve, 20));
	assert.ok(current().stopped);
	assert.equal(bridge.stats.value, 8);
	assert.match(bridge.stats.error, /Тайм-аут/);
});

test('50,000 background entities, uneven updates, direct seek and blocked Worker agree', t => {
	fakeWorker(t);
	globalThis.Worker = class { constructor() { throw new Error('blocked'); } };
	const init = { count: 50000, seed: 33 };
	const run = createBackgroundModel(init);
	const expected = createBackgroundModel(init)(1275);
	const sim = createBackground(init.count, init.seed);
	for (let tick = 1; tick < 1275; tick++) {
		run(tick);
		if (tick % 17 === 0) sim.advanceTo(tick);
	}
	sim.advanceTo(1275);
	assert.deepEqual(run(1275), expected);
	assert.equal(sim.stats.checksum, expected.checksum);
	assert.notEqual(sim.stats.checksum, createBackgroundModel(init)(1274).checksum);
	assert.equal(sim.stats.count, 50000);
	assert.equal(sim.stats.tick, 1275);
	assert.equal(sim.stats.status, 'fallback');
	assert.equal(sim.stats.error, 'blocked');
	sim.dispose();
	assert.equal(sim.stats.status, 'disposed');
});
