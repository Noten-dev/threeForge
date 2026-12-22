import assert from 'node:assert/strict';
import test from 'node:test';
import { SaveStore } from '../../threeForge.js';

const options = { game: 'forest', version: 2, validate: state => Number.isInteger(state.chapter) };

test('SaveStore: JSON переносится без DOM и не сохраняет ссылки на живое состояние', () => {
	const saves = new SaveStore(options);
	const state = { chapter: 1, items: ['компас', null, { used: false }], x: -0.5 };
	const json = saves.encode(state);
	assert.deepEqual(JSON.parse(json), { game: 'forest', version: 2, state });
	const restored = saves.decode(json);
	assert.deepEqual(restored, state);
	restored.items.pop();
	assert.deepEqual(saves.decode(json), state);
});

test('SaveStore: формат, версия и правила игры проверяются до обращения к IndexedDB', async () => {
	for (const game of ['', ' ', null, 1]) assert.throws(() => new SaveStore({ game }));
	for (const version of [0, -1, 1.1, '1']) assert.throws(() => new SaveStore({ ...options, version }));
	assert.throws(() => new SaveStore({ ...options, validate: 'invalid' }));
	const saves = new SaveStore(options);
	const json = saves.encode({ chapter: 1 });
	assert.throws(() => new SaveStore({ game: 'other', version: 2 }).decode(json), /игр/);
	assert.throws(() => new SaveStore({ game: 'forest' }).decode(json), /верси/);
	for (const invalid of ['{', 'null', '[]', '{}', 0, json.replace('1', '1e500'),
		json.replace('chapter', 'level'), json.replace('2', '"2"')]) {
		assert.throws(() => saves.decode(invalid));
	}
	await assert.rejects(saves.save('first', { chapter: .5 }), /состояни/);
	await assert.rejects(saves.save(' ', { chapter: 1 }), /слот/);
	await assert.rejects(saves.load(1), /слот/);
	await assert.rejects(saves.remove(null), /слот/);
	await assert.rejects(saves.list(), /IndexedDB/);
});

test('SaveStore: сериализация не превращает нечисловые значения в null и не теряет поля', () => {
	const saves = new SaveStore({ game: 'forest' });
	const cycle = {};
	cycle.self = cycle;
	for (const invalid of [null, 42, [], { value: NaN }, { list: [Infinity] }, { missing: undefined },
		{ bad: () => 1 }, { id: 2n }, { runtime: new Map() }, { created: new Date() }, cycle]) {
		assert.throws(() => saves.encode(invalid));
	}
	assert.throws(() => saves.decode('{"game":"forest","version":1,"state":{"x":1e500}}'));
});
