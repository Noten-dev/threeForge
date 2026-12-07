import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advance, createRun, objective, report } from '../../../examples/last-signal/state.js';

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
