import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { SaveStore } from '../../threeForge.js';
import { advance, captureProgress, createRun, objective, report, restoreRun } from '../../../examples/last-signal/state.js';

function act(run, ...actions) {
	for (const action of actions) assert.equal(advance(run, action), true, action);
}

test('проход через шлюз: обязательные действия нельзя пропустить или повторить', () => {
	const run = createRun();
	assert.equal(advance(run, 'tower'), false);
	act(run, 'start');
	assert.equal(advance(run, 'relay'), false);
	assert.equal(advance(run, 'clear'), false);
	act(run, 'gauge');
	assert.equal(advance(run, 'gauge'), false);
	act(run, 'clear');
	assert.equal(advance(run, 'detour'), false);
	assert.equal(advance(run, 'mark'), false);
	assert.equal(advance(run, 'tower'), false);
	assert.equal(objective(run)[3], 'relay');
	assert.equal(report(run), '');
	act(run, 'relay', 'tower');
	assert.equal(advance(run, 'tower'), false);
	assert.match(report(run), /\+34 см.*открыт вручную/);
	assert.doesNotMatch(report(run), /1987|обход/);
	assert.equal(run.log.filter(line => /тридцать четыре/.test(line.text)).length, 1);
});

test('восточный обход: метка даёт свидетельство, но не закрывает доступ к финалу', () => {
	for (const mark of [false, true]) {
		const run = createRun();
		act(run, 'start', 'gauge', 'detour', 'relay');
		if (mark) {
			act(run, 'mark');
			assert.equal(advance(run, 'mark'), false);
			assert.match(run.log.at(-1).text, /отец/);
		}
		act(run, 'tower');
		assert.match(report(run), /пройден восточный обход/);
		assert.equal(report(run).includes('1987'), mark);
	}
});

const controller = { feet: new Vector3(5, 2.52, -13), yaw: 4 * Math.PI + .5, pitch: -.34 };
const saves = new SaveStore({ game: 'last-signal', validate: state => restoreRun(state) !== null });

test('загрузка каждого этапа сохраняет порядок журнала, маршрут и необязательную метку', () => {
	for (const actions of [
		['start', 'gauge', 'clear', 'relay'],
		['start', 'gauge', 'detour', 'relay'],
		['start', 'gauge', 'detour', 'mark', 'relay'],
		['start', 'gauge', 'detour', 'relay', 'mark'],
	]) {
		const run = createRun();
		for (const action of actions) {
			act(run, action);
			const reached = run.route === 'detour' && (run.phase === 'tower' || run.mark);
			const state = saves.decode(saves.encode(captureProgress(run, controller, reached)));
			assert.deepEqual(state.feet, controller.feet.toArray());
			assert.equal(state.yaw, .5);
			assert.equal(state.pitch, controller.pitch);
			const next = restoreRun(state);
			assert.deepEqual(next, run);
			assert.equal(advance(next, action), false);
			assert.deepEqual(next.log, run.log);
		}
	}
});

test('отбрасываем рассинхронизацию фаз, невозможные действия и повреждённые координаты', () => {
	const run = createRun();
	act(run, 'start', 'gauge', 'detour', 'mark');
	const state = captureProgress(run, controller, true);
	const before = structuredClone(state);
	for (const patch of [
		{ journal: [] }, { journal: 'mark' }, { journal: [...state.journal, 'mark'] },
		{ journal: ['start', 'clear'] }, { journal: ['start', 'gauge', 'clear', 'mark'] },
		{ journal: ['start', 'gauge', 'detour', 'misspelled'] }, { phase: 'gate' }, { route: 'clear' },
		{ detourReached: false }, { detourReached: 'true' }, { feet: ['1', 2, 3] }, { feet: null },
		{ feet: [0, 0] }, { feet: [0, 2, 9999] }, { feet: [0, -50, 0] }, { yaw: 1e30 },
		{ pitch: 2 }, { savedAt: null },
	]) {
		assert.throws(() => saves.encode({ ...state, ...patch }));
	}
	assert.deepEqual(state, before);
	act(run, 'relay');
	assert.throws(() => saves.encode(captureProgress(run, controller, false)));
	act(run, 'tower');
	assert.throws(() => saves.encode(captureProgress(run, controller, true)));
});
