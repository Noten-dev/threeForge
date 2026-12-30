import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine, SaveStore, Simulation, createPRNG } from '../../threeForge.js';

function createRun() {
	return new Simulation({
		state: { values: [2, 5], rolls: [] }, seed: 7,
		resolve(before, { from, to }, { random, tick }) {
			assert.ok(Object.isFrozen(before.values));
			return { to, value: before.values[from], roll: random(), tick };
		},
		commit(state, results, sim) {
			for (const { to, value, roll, tick } of results) {
				assert.equal(tick, sim.tick);
				state.values[to] = value;
				state.rolls.push(roll);
			}
		},
		update(state, h, sim) {
			state.total = (state.total || 0) + sim.random() * h;
		}
	});
}

test('PRNG keeps its existing sequence and can be resumed from one uint32', () => {
	const random = createPRNG(7);
	assert.equal(random(), 0.011704753153026104);
	const next = createPRNG(random.getState());
	assert.equal(next(), random());
	assert.equal(next(), 0.97690763277933);
});

test('simultaneous exchange resolves once from one read-only state, independent of order', () => {
	for (const order of [[0, 1], [1, 0]]) {
		let first, commits = 0;
		const sim = new Simulation({
			state: { cells: [3, 5] },
			resolve(state, from) {
				first ??= state;
				assert.equal(state, first);
				assert.throws(() => state.cells[0]++, TypeError);
				return { to: 1 - from, value: state.cells[from] };
			},
			commit(state, moves) {
				assert.equal(moves.length, 2);
				commits++;
				for (const { to, value } of moves) state.cells[to] = value;
			}
		});
		sim.plan();
		for (const from of order) sim.enqueue(from);
		assert.equal(sim.advance(100), 0);
		assert.equal(sim.step(), 0);
		assert.equal(sim.pending, 2);
		assert.equal(sim.execute(3).advance(1), 3);
		assert.equal(sim.phase, 'planning');
		assert.equal(sim.backlog, 0);
		assert.equal(sim.pending, 0);
		assert.equal(commits, 1);
		assert.deepEqual(sim.state.cells, [5, 3]);
	}
});

test('queued commands are copied, ordered within a tick and may schedule work from commit', () => {
	const log = [];
	const sim = new Simulation({
		resolve: (_, cmd) => cmd.id,
		commit(_, ids, sim) {
			log.push([sim.tick, ids]);
			if (sim.tick === 1) sim.enqueue({ id: 4 });
		}
	});
	const cmd = { id: 1 };
	sim.enqueue({ id: 3 }, 1).enqueue(cmd).enqueue({ id: 2 }).enqueue({ id: 5 }, 2);
	cmd.id++;
	sim.step(2);
	assert.deepEqual(log, [[1, [1, 2]], [2, [3, 4]]]);
	assert.equal(sim.pending, 1);
	sim.clear().step();
	assert.equal(log.length, 2);
	assert.equal(sim.pending, 0);
});

test('failed resolution leaves state, queue and random stream unchanged', () => {
	let reject = true;
	const sim = new Simulation({
		resolve(_, cmd, { random }) {
			random();
			if (reject) throw new Error('conflict');
			return cmd;
		},
		commit(state, [value]) { state.value = value; }
	});
	sim.enqueue({ id: 5 });
	const saved = sim.snapshot();
	assert.throws(() => sim.step(), /conflict/);
	assert.deepEqual(sim.snapshot(), saved);
	reject = false;
	sim.step();
	assert.equal(sim.state.value.id, 5);
});

test('simulation runs identically at different frame rates, including < max step budget', () => {
	function run(fps) {
		const sim = createRun();
		sim.enqueue({ from: 0, to: 1 }, 90);
		if (fps) for (let frame = 0; frame < 10 * fps; frame++) sim.advance(1 / fps);
		else sim.step(600);
		const { tick, state, randomState, queue } = sim.snapshot();
		return { tick, state, randomState, queue };
	}
	const reference = run(0);
	assert.equal(reference.tick, 600);
	for (const fps of [1, 2, 30, 60, 144, 240]) assert.deepEqual(run(fps), reference, fps + ' fps');
});

test('long stalls preserve time debt, pause and manual steps keep the fractional remainder', () => {
	const sim = new Simulation({ maxSubSteps: 5 });
	assert.equal(sim.advance(60), 5);
	assert.equal(sim.alpha, 1);
	for (let i = 0; i < 719; i++) sim.advance(0);
	assert.equal(sim.tick, 3600);
	assert.equal(sim.backlog, 0);
	sim.timeScale = 0.5;
	sim.advance(1 / 60);
	assert.equal(sim.alpha, 0.5);
	assert.equal(sim.pause().advance(5), 0);
	assert.equal(sim.step(), 1);
	assert.equal(sim.resume().advance(1 / 60), 1);
	assert.equal(sim.tick, 3602);
	assert.equal(sim.alpha, 0);
	sim.timeScale = 0;
	assert.equal(sim.advance(10), 0);
});

test('Simulation works as an Engine system and emits exact phase boundaries', () => {
	const engine = new Engine({ fixedTimeStep: 1 / 30 });
	const sim = new Simulation({ fixedTimeStep: 1 / 60 });
	const phases = [], ticks = [];
	sim.addEventListener('phasechange', e => phases.push([e.phase, sim.tick]));
	sim.addEventListener('tick', e => ticks.push(e.tick));
	engine.addSystem(sim);
	sim.plan().execute(3);
	engine.frame(1 / 30).frame(1 / 30);
	assert.equal(sim.phase, 'planning');
	sim.realtime();
	engine.pause().frame(1).resume().frame(1 / 30);
	assert.deepEqual(ticks, [1, 2, 3, 4, 5]);
	assert.deepEqual(phases, [['planning', 0], ['executing', 0], ['planning', 3], ['realtime', 3]]);
	engine.removeSystem(sim).dispose();
	sim.dispose();
});

test('different periods and offsets update independent groups with accumulated dt', () => {
	const sim = new Simulation({ fixedTimeStep: 0.25 });
	const log = [];
	const low = (_, dt, sim) => log.push([sim.tick, dt]);
	sim.addSystem(low, { every: 4, offset: 1 }).addSystem(low);
	sim.addSystem((state, dt) => { state.total = (state.total ?? 0) + dt; }, { every: 2 });
	sim.step(5);
	sim.removeSystem(low).step(5);
	assert.deepEqual(log, [[1, 0.25], [5, 1]]);
	assert.equal(sim.state.total, 2.5);
});

test('Динамический период 1 → 12 → 1 не удваивает и не теряет время, включая восстановление', () => {
	const add = (state, dt) => state.total += dt;
	const make = () => new Simulation({ state: { total: 0 }, fixedTimeStep: 1 });
	const sim = make().addSystem(add);
	sim.step(11);
	sim.removeSystem(add).addSystem(add, { every: 12 });
	const saved = sim.snapshot();
	const restored = make().addSystem(add, { every: 12 }).restore(saved);
	for (const run of [sim, restored]) {
		run.step();
		assert.equal(run.state.total, 12);
		run.step(5);
		run.removeSystem(add).addSystem(add);
		run.step();
		assert.equal(run.state.total, 18);
		run.removeSystem(add);
		run.step(3);
		run.addSystem(add, { every: 12, offset: 10 });
		run.step();
		assert.equal(run.state.total, 19);
	}
	assert.throws(() => make().addSystem(add).restore(saved));
	assert.throws(() => restored.restore({ ...saved, systemTimes: [[0, 12, 0, 15]] }));
	assert.equal(restored.tick, 22);
});

test('Старые снимки восстанавливают период и смещение без дополнительной метаинформации', () => {
	const add = (state, dt) => state.push(dt);
	const sim = new Simulation({ state: [], fixedTimeStep: 1 }).addSystem(add, { every: 5, offset: 2 });
	sim.step(4);
	const saved = sim.snapshot();
	assert.equal(saved.systemTimes, undefined);
	sim.step(20);
	sim.restore(saved).step(3);
	assert.deepEqual(sim.state, [2, 5]);
});

test('SaveStore JSON round trip in mid-turn preserves debt, queued work, phase and RNG', () => {
	const store = new SaveStore({ game: 'sim', version: 3 });
	const sim = createRun();
	sim.timeScale = 2;
	sim.plan().enqueue({ from: 1, to: 0 }).enqueue({ from: 0, to: 1 }, 5).execute(8);
	sim.advance(3.5 / 120);
	assert.equal(sim.tick, 3);
	assert.equal(sim.remaining, 5);
	const snapshot = store.decode(store.encode(sim.pause().snapshot()));
	const restored = createRun().restore(snapshot);
	snapshot.state.values[0]++;
	snapshot.queue[0][1][0].from++;
	assert.deepEqual(restored.snapshot(), sim.snapshot());
	for (const run of [sim, restored]) {
		run.resume().advance(1);
		assert.equal(run.phase, 'planning');
		assert.equal(run.tick, 8);
		run.realtime().step(120);
	}
	assert.deepEqual(restored.snapshot(), sim.snapshot());
});

test('invalid inputs are rejected before restore changes live state', () => {
	const sim = createRun().enqueue({ from: 0, to: 1 });
	const original = sim.snapshot();
	for (const patch of [
		{ version: 0 }, { tick: 1 }, { fixedTimeStep: 1 }, { remaining: 1 }, { phase: 'executing' },
		{ phase: 'other' }, { randomState: -1 }, { paused: 1 }, { timeScale: -1 }, { due: Infinity },
		{ state: new Set() }, { queue: [[0, [1]]] }, { queue: [[1, []]] }, { queue: [[1, [2]], [1, [3]]] }
	]) {
		assert.throws(() => sim.restore({ ...original, ...patch }));
		assert.deepEqual(sim.snapshot(), original);
	}
	assert.throws(() => new Simulation({ fixedTimeStep: 0 }));
	assert.throws(() => new Simulation({ resolve() {} }));
	assert.throws(() => new Simulation().restore(original));
	assert.throws(() => sim.enqueue(undefined));
	assert.throws(() => sim.enqueue({}, -1));
	assert.throws(() => sim.advance(NaN));
	assert.throws(() => sim.step(1.5));
	assert.throws(() => sim.execute(0));
	assert.throws(() => sim.addSystem(() => {}, { every: 3, offset: 3 }));
});

test('six headless hours, repeatable from halfway, no growth of consumed queue', () => {
	function start() {
		return new Simulation({
			state: { sum: 0 }, seed: 92,
			resolve: (_, x) => x, commit: (s, [x]) => { s.sum += x; },
			update(state, _, sim) {
				if (sim.tick % 60 === 0) sim.enqueue(sim.random());
				if (sim.tick === 1) assert.throws(() => sim.step(), /внутри/);
			}
		});
	}
	const sim = start();
	const ticks = 3 * 3600 * 60;
	sim.step(ticks);
	const another = start().restore(sim.snapshot());
	for (const s of [sim, another]) {
		s.step(ticks);
		assert.equal(s.tick, 1296000);
		assert.equal(s.pending, 1);
		assert.equal(s.snapshot().queue.length, 1);
	}
	assert.deepEqual(sim.snapshot(), another.snapshot());
});

test('Ошибка resolve в середине advance сохраняет только неиспользованный остаток времени', () => {
	let reject = true;
	const sim = new Simulation({
		resolve() { if (reject) throw new Error('conflict'); },
		commit() {}
	});
	sim.enqueue({id: 1},2);
	assert.throws(()=>sim.advance(5/60), /conflict/);
	assert.equal(sim.tick,2);
	assert.equal(sim.pending,1);
	reject = false;
	assert.equal(sim.advance(0),3);
	assert.equal(sim.tick,5);
	assert.equal(sim.backlog,0);
});
