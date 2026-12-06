import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Box3, Vector3 } from 'three';
import { createModel, getModelPreset, getModelPresets } from '../../threeForge.js';
import { readCatalogRecipe, searchModelCatalog } from './model-catalog-data.mjs';

function run(tool, ...args) {
	return JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL(`./${tool}.mjs`, import.meta.url)), ...args], { encoding: 'utf8' }));
}

function measure(recipe) {
	const model = createModel(recipe);
	try {
		let meshes = 0;
		model.traverse(node => { if (node.isMesh) meshes++; });
		return { meshes, bounds: new Box3().setFromObject(model, true).getSize(new Vector3()).toArray() };
	} finally { model.dispose(); }
}

async function fixture(t) {
	const root = await mkdtemp(join(tmpdir(), 'threeforge-catalog-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	await Promise.all(['models', 'components'].map(dir => mkdir(join(root, dir))));
	return { root, save: (kind, ref, recipe, fields) => writeFile(join(root, kind + 's', ref + '.json'),
		JSON.stringify({ title: ref, description: ref, tags: [], recipe, ...fields })) };
}

test('каталог публикует отдельные рецепты всех пресетов и реальные PNG-превью', async () => {
	const { entries } = run('model-catalog', 'search');
	for (const { name } of getModelPresets()) {
		const ref = name + '@1';
		assert.ok(entries.some(entry => entry.ref === ref));
		assert.deepEqual(measure(await readCatalogRecipe(ref)), measure(getModelPreset(name)), ref);
	}
	for (const { ref, preview } of entries) {
		const png = await readFile(preview);
		assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', ref);
		assert.equal(png.readUInt32BE(16), 768, ref);
		assert.equal(png.readUInt32BE(20), 768, ref);
		assert.ok(measure(await readCatalogRecipe(ref)).meshes > 0, ref);
	}
	assert.deepEqual((await searchModelCatalog('КАМЕННАЯ башня')).map(entry => entry.ref), ['tower@1']);
	assert.deepEqual(await searchModelCatalog('rover несущестующий-тег'), []);
});

test('экспорт варианта ровера сохраняет пути ID и фиксирует замену узла и колеи', () => {
	const base = run('model-recipe', '--catalog', 'rover@1');
	const variant = run('model-recipe', '--catalog', 'rover-wide@1');
	const exported = run('model-catalog', 'export', 'rover-wide@1');
	assert.deepEqual(measure(exported), { meshes: variant.meshes, bounds: variant.bounds.size });
	assert.equal(base.meshes, variant.meshes);
	assert.ok(variant.bounds.size[0] > base.bounds.size[0]);
	const axle = report => report.tree.children.find(node => node.recipePath === 'axle');
	const firstTire = report => axle(report).children.find(node => node.recipePath === 'axle/wheel')
		.children.find(node => node.recipePath === 'axle/wheel/tire');
	assert.notEqual(firstTire(base).triangles, firstTire(variant).triangles);
});

test('две версии одной зависимости независимы даже с одинаковыми псевдонимами и материалами', async t => {
	const { root, save } = await fixture(t);
	const part = { material: 'finish' };
	await save('component', 'panel@1', part, { materials: { finish: { color: 0xff0000 } } });
	await save('component', 'frame@1', { use: 'panel' }, { dependencies: { panel: 'panel@1' } });
	await save('model', 'base@1', { parts: [{ use: 'frame' }] }, { dependencies: { frame: 'frame@1' } });
	const before = await readCatalogRecipe('base@1', root);
	await save('component', 'panel@2', part, { materials: { finish: { color: 0x0000ff } } });
	await save('component', 'frame@2', { use: 'panel' }, { dependencies: { panel: 'panel@2' } });
	await save('model', 'dual@1', { parts: [{ use: 'old' }, { use: 'new', position: [1, 0, 0] }] },
		{ dependencies: { old: 'frame@1', new: 'frame@2' } });
	assert.deepEqual(await readCatalogRecipe('base@1', root), before);
	const dual = createModel(await readCatalogRecipe('dual@1', root));
	try { assert.deepEqual(dual.children.map(mesh => mesh.material.color.getHex()), [0xff0000, 0x0000ff]); }
	finally { dual.dispose(); }
});

test('каталог не подбирает версию автоматически, не раскрывает циклы и отклоняет preset', async t => {
	const { root, save } = await fixture(t);
	await save('component', 'panel@2', { type: 'box' });
	await save('component', 'a@1', { use: 'b' }, { dependencies: { b: 'b@1' } });
	await save('component', 'b@1', { use: 'a' }, { dependencies: { a: 'a@1' } });
	await save('model', 'missing@1', { parts: [{ use: 'panel' }] }, { dependencies: { panel: 'panel@1' } });
	await save('model', 'floating@1', { parts: [{ use: 'panel' }] }, { dependencies: { panel: 'panel' } });
	await save('model', 'mutable@1', { preset: 'rover' });
	for (const [ref, error] of [
		['missing@1', /Нет записи каталога component:panel@1/], ['floating@1', /точная ссылка/],
		['component:a@1', /a@1 → b@1 → a@1/], ['mutable@1', /не может зависеть от preset/], ['../panel@2', /точная ссылка/]
	]) await assert.rejects(readCatalogRecipe(ref, root), error);
});
