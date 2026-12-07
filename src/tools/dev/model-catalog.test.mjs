import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Box3, Group, Matrix4, PerspectiveCamera, Vector3 } from 'three';
import { createModel, createModelPrefab, createModelPrefabBatch, getModelPreset, getModelPresets, PhysicsWorld, validateModelPrefab } from '../../threeForge.js';
import { createCatalogVariant, readCatalogModel, readCatalogRecipe, searchModelCatalog } from './model-catalog-data.mjs';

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
	await Promise.all(['models', 'components', 'prefabs'].map(dir => mkdir(join(root, dir))));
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
	for (const { ref, preview, kind, format } of entries) {
		const png = await readFile(preview);
		assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', ref);
		assert.equal(png.readUInt32BE(16), 768, ref);
		assert.equal(png.readUInt32BE(20), 768, ref);
		if (kind !== 'prefab' && format === 'recipe') assert.ok(measure(await readCatalogRecipe(ref)).meshes > 0, ref);
	}
	assert.deepEqual((await searchModelCatalog('КАМЕННАЯ башня')).map(entry => entry.ref), ['tower@1']);
	assert.deepEqual(await searchModelCatalog('rover несущестующий-тег'), []);
});

test('поиск отличает glTF от рецептов, а export и --unmerged отклоняют glTF', () => {
	const { entries } = run('model-catalog', 'search', 'model', 'GLTF', 'маяк');
	assert.equal(entries.length, 1);
	const [{ ref, format, source }] = entries;
	assert.equal(ref, 'field-beacon@1');
	assert.equal(format, 'gltf');
	assert.deepEqual(source, { url: '/catalog/models/field-beacon@1/beacon.gltf', scene: 1 });
	for (const [tool, args, message] of [
		['model-catalog', ['export', ref], /export доступен только для JSON-рецептов/],
		['model-recipe', ['--unmerged', '--catalog', ref], /--unmerged применим только к JSON-рецептам/]
	]) {
		const result = spawnSync(process.execPath, [fileURLToPath(new URL(`./${tool}.mjs`, import.meta.url)), ...args], { encoding: 'utf8' });
		assert.equal(result.status, 1, result.stderr);
		assert.equal(result.stdout, '');
		assert.match(JSON.parse(result.stderr).errors[0], message);
	}
});

test('поиск prefab ссылается на превью версии модели, CLI экспортирует дескриптор', () => {
	const { entries: [prefab] } = run('model-catalog', 'search', 'prefab', 'field-beacon@1');
	assert.equal(prefab.ref, 'prefab:field-beacon@1');
	assert.equal(prefab.model, 'field-beacon@1');
	assert.equal(prefab.preview, run('model-catalog', 'search', 'model', 'field-beacon').entries[0].preview);
	const input = run('model-catalog', 'export-prefab', 'field-beacon@1');
	assert.equal(input.url, '/catalog/models/field-beacon@1/beacon.gltf');
	assert.equal(input.scene, 1);
	assert.equal(input.prefab.animations.signal.clip, 'Signal');
});

test('каталог раскрывает точные версии LOD и отклоняет отсутствующую версию', async t => {
	const { root, save } = await fixture(t);
	await save('model', 'crate@1', { type: 'box' });
	await save('component', 'panel@1', { id: 'panel', type: 'box' });
	await save('model', 'crate-low@1', { parts: [{ id: 'face', use: 'panel' }] }, { dependencies: { panel: 'panel@1' } });
	await save('model', 'crate-low@2', { type: 'sphere' });
	await save('model', 'crate-far@1', undefined, { gltf: { file: 'far.glb', scene: 1 } });
	const lod = [{ distance: 10, model: 'crate-low@1' }, { distance: 20, model: 'crate-far@1' }];
	await save('prefab', 'cargo@1', undefined, { model: 'crate@1', prefab: { lod } });
	const [entry] = await searchModelCatalog('prefab cargo', root);
	assert.equal(entry.lodLevels, 3);
	const { prefab } = await readCatalogModel('prefab:cargo@1', root);
	assert.deepEqual(measure(prefab.lod[0].model.recipe).bounds, [1, 1, 1]);
	assert.deepEqual(prefab.lod[1].model, { kind: 'gltf', url: '/catalog/models/crate-far@1/far.glb', scene: 1 });
	lod[0].model = 'crate-low@3';
	await save('prefab', 'cargo@1', undefined, { model: 'crate@1', prefab: { lod } });
	await assert.rejects(readCatalogModel('prefab:cargo@1', root), /crate-low@3/);
	await assert.rejects(searchModelCatalog('prefab cargo', root), /crate-low@3/);
});

test('LOD использует мировые позиции, zoom и гистерезис нескольких уровней', async () => {
	const level = (distance, hysteresis, name) => ({ distance, hysteresis, model: { kind: 'recipe', recipe: { name, type: 'box' } } });
	const parent = new Group();
	parent.position.x = 12;
	const camera = new PerspectiveCamera();
	const cameraRig = new Group();
	cameraRig.position.x = 12;
	cameraRig.add(camera);
	const instance = await createModelPrefab({ kind: 'recipe', recipe: { name: 'near', type: 'box' },
		prefab: { lod: [level(10, 0.25, 'mid'), level(20, 0.25, 'far')] } }, { parent });
	const names = [];
	instance.root.traverseVisible(node => { if (node.name && node !== instance.root) names.push(node.name); });
	assert.ok(names.includes('near') && !names.includes('mid') && !names.includes('far'));
	let disposals = 0;
	instance.root.traverse(node => node.geometry?.addEventListener('dispose', () => disposals++));
	const select = z => { camera.position.z = z; return instance.updateLOD(camera); };
	assert.deepEqual([9, 10, 9, 7.5, 7.49, 20, 17, 15, 14.99, 0].map(select), [0, 1, 1, 1, 0, 2, 2, 2, 1, 0]);
	camera.zoom = 2;
	assert.equal(select(19), 0);
	assert.equal(select(20), 1);
	instance.dispose();
	instance.dispose();
	assert.equal(disposals, 3);
	assert.equal(parent.children.length, 0);
});

test('батч выбирает LOD для отдельных поз и не обновляет буферы в зоне гистерезиса', async () => {
	const rootParent = new Group();
	rootParent.position.set(100, 0, 0);
	const input = { kind: 'recipe', recipe: { parts: [{ name: 'mirror', type: 'box', scale: [-1, 1, 1], position: [1, 0, 0] }] },
		prefab: { lod: [{ distance: 10, hysteresis: 0.25, model: { kind: 'recipe', recipe: { name: 'low', type: 'box' } } }] } };
	const placements = [{}, { position: [12, 0, 0], rotation: [0, Math.PI / 2, 0], scale: 2 }];
	const batch = await createModelPrefabBatch(input, { placements, parent: rootParent });
	const near = batch.root.getObjectByName('mirror');
	batch.root.updateWorldMatrix(true, true);
	const matrix = new Matrix4();
	near.getMatrixAt(1, matrix);
	assert.ok(matrix.determinant() > 0);
	assert.ok(new Vector3().setFromMatrixPosition(matrix.premultiply(near.matrixWorld)).distanceTo(new Vector3(112, 0, -2)) < 1e-6);
	const camera = new PerspectiveCamera();
	camera.position.x = 100;
	assert.equal(batch.updateLOD(camera), 1);
	const [far] = batch.root.children.filter(node => node !== near);
	assert.deepEqual([near.count, far.count], [1, 1]);
	const versions = [near.instanceMatrix.version, far.instanceMatrix.version];
	camera.position.x = 104;
	assert.equal(batch.updateLOD(camera), 0);
	assert.deepEqual([near.instanceMatrix.version, far.instanceMatrix.version], versions);
	camera.zoom = 2;
	assert.equal(batch.updateLOD(camera), 1);
	assert.deepEqual([near.count, far.count, far.visible], [2, 0, false]);
	const bounds = new Box3().setFromObject(batch.root);
	assert.ok(bounds.containsPoint(new Vector3(112, 0, -2)));
	rootParent.position.x = 150;
	assert.equal(batch.updateLOD(camera), 2);
	assert.deepEqual([near.count, far.count, near.visible], [0, 2, false]);
	let released = 0;
	for (const mesh of [near, far]) {
		mesh.addEventListener('dispose', () => released++);
		mesh.geometry.addEventListener('dispose', () => released++);
	}
	batch.dispose();
	batch.dispose();
	assert.equal(released, 4);
	assert.equal(rootParent.children.length, 0);
});

test('батч отклоняет несовместимую модель, не публикуя частично собранный корень', async () => {
	const parent = new Group();
	const input = { kind: 'recipe', recipe: { type: 'box' }, prefab: {} };
	for (const placements of [[], [null], [{ scale: 0 }], [{ rotation: [0, Infinity, 0] }]]) {
		await assert.rejects(createModelPrefabBatch(input, { placements, parent }), /placements/);
	}
	const placements = [{}];
	const lod = [{ distance: 10, model: { kind: 'recipe', recipe: { type: 'box', material: { transparent: true, opacity: 0.5 } } } }];
	await assert.rejects(createModelPrefabBatch({ ...input, prefab: { lod } }, { placements, parent }), /LOD 1.*прозрачные/);
	await assert.rejects(createModelPrefabBatch({ ...input, recipe: {
		scale: [2, 1, 1], parts: [{ type: 'box', rotation: [0, Math.PI / 4, 0] }]
	} }, { placements, parent }), /shear/);
	await assert.rejects(createModelPrefabBatch({ kind: 'gltf', url: '/missing.glb', prefab: {
		animations: { move: { clip: 'Move' } }
	} }, { placements, parent }), /состояния анимации/);
	assert.equal(parent.children.length, 0);
});

test('LOD отклоняет неверный порядок, несовместимый гистерезис и плохие источники', async () => {
	const model = { kind: 'recipe', recipe: { type: 'box' } };
	for (const [lod, path] of [
		[[], /prefab\.lod:/],
		[[{ distance: 0, model }], /lod\[0\]\.distance/],
		[[{ distance: 10, model }, { distance: 10, model }], /lod\[1\]\.distance/],
		[[{ distance: 10, model }, { distance: 20, hysteresis: 0.5, model }], /lod\[1\]\.hysteresis/],
		[[{ distance: 10, hysteresis: 1, model }], /lod\[0\]\.hysteresis/],
		[[{ distance: 10, model: { kind: 'recipe', recipe: { type: 'missing' } } }], /lod\[0\]\.model/],
		[[{ distance: 10, model: { kind: 'gltf', url: 'far.glb', scene: -1 } }], /lod\[0\]\.model\.scene/]
	]) {
		assert.ok(validateModelPrefab({ lod }, 'recipe').errors.some(error => path.test(error)));
		await assert.rejects(createModelPrefab({ ...model, prefab: { lod } }), path);
	}
});

test('prefab рецепта размещает визуальную модель, сокеты, AABB и сферу-сенсор независимо', async t => {
	const { root, save } = await fixture(t);
	await save('model', 'crate@1', { type: 'box', geometry: { width: 4, height: 2, depth: 2 } });
	await save('model', 'crate@2', { type: 'sphere', geometry: { radius: 5 } });
	await save('prefab', 'cargo@1', undefined, { model: 'crate@1', prefab: {
		sockets: { mount: { position: [1, 2, 0] } },
		colliders: {
			crate: { shape: 'aabb', position: [1, 1, 0], halfExtents: [2, 1, 1] },
			trigger: { shape: 'sphere', position: [0, 4, 0], radius: 0.5, sensor: true, collisionGroup: 2 }
		}
	} });
	const input = await readCatalogModel('prefab:cargo@1', root);
	const physics = new PhysicsWorld();
	const parent = new Group();
	parent.position.x = 10;
	const first = await createModelPrefab(input, { parent, physics, position: [2, 0, 0], rotation: [0, Math.PI / 2, 0] });
	const second = await createModelPrefab(input, { parent, physics, position: [-2, 0, 0] });
	const attached = new Group();
	first.sockets.mount.add(attached);
	assert.deepEqual(new Box3().setFromObject(first.model, true).getSize(new Vector3()).toArray().map(Math.round), [2, 2, 4]);
	assert.ok(attached.getWorldPosition(new Vector3()).distanceTo(new Vector3(12, 2, -1)) < 1e-8);
	assert.equal(second.sockets.mount.children.length, 0);
	const ray = (x, z, filter) => physics.raycast(new Vector3(x, 8, z), new Vector3(0, -1, 0), 10, null, filter);
	assert.equal(ray(12, -2.7).body, first.colliders.crate);
	assert.equal(ray(12, 0, { collisionMask: 2 }), null);
	assert.equal(ray(12, 0, { includeSensors: true, collisionMask: 1 }).body, first.colliders.crate);
	first.root.scale.set(2, 1, 1);
	parent.position.x = 11;
	first.syncColliders();
	second.syncColliders();
	const hit = ray(13, 0, { includeSensors: true, collisionMask: 2 });
	assert.equal(hit.body, first.colliders.trigger);
	assert.ok(Math.abs(hit.point.y - 5) < 1e-8);
	first.dispose();
	first.dispose();
	assert.equal(attached.parent, null);
	assert.equal(ray(13, 0), null);
	assert.equal(ray(10, 0).body, second.colliders.crate);
	assert.equal(second.root.parent, parent);
	second.dispose();
	assert.equal(parent.children.length, 0);
	assert.equal(ray(10, 0), null);
});

test('prefab отклоняет ссылки без версии, отсутствующие модели и ошибки конфигурации', async t => {
	const { root, save } = await fixture(t);
	await save('model', 'crate@1', { type: 'box' });
	for (const [model, prefab, error] of [
		['crate', {}, /точная ссылка/],
		['crate@2', {}, /нет записи каталога/i],
		['crate@1', { sockets: { mount: { position: [1, 2] } } }, /sockets.*position/],
		['crate@1', { colliders: { base: { shape: 'aabb', halfExtents: [1, 0, 1] } } }, /colliders.*halfExtents/],
		['crate@1', { colliders: { base: { shape: 'sphere', radius: 1, collisionMask: -1 } } }, /colliders.*collisionMask/],
		['crate@1', { animations: { signal: { clip: 'Signal' } } }, /animations.*только для glTF/]
	]) {
		await save('prefab', 'bad@1', undefined, { model, prefab });
		await assert.rejects(readCatalogModel('prefab:bad@1', root), error);
	}
});

test('путь GLB закреплён за версией; glTF не может ссылаться на чужой каталог', async t => {
	const { root, save } = await fixture(t);
	await save('model', 'asset@1', undefined, { gltf: { file: 'nested/model.glb' } });
	await save('model', 'asset@2', undefined, { gltf: { file: 'nested/model.glb', scene: 0 } });
	assert.deepEqual(await readCatalogModel('asset@1', root), { kind: 'gltf', url: '/catalog/models/asset@1/nested/model.glb', scene: undefined });
	assert.deepEqual(await readCatalogModel('asset@2', root), { kind: 'gltf', url: '/catalog/models/asset@2/nested/model.glb', scene: 0 });
	for (const file of ['../asset@1/model.glb', '/model.gltf', 'https://example.com/model.glb', 'x/%2e%2e/model.glb', 'x\\model.glb', 'model.obj']) {
		await save('model', 'bad@1', undefined, { gltf: { file } });
		await assert.rejects(readCatalogModel('bad@1', root), /gltf\.file/);
	}
	for (const scene of [-1, 0.5, '1', null]) {
		await save('model', 'bad@1', undefined, { gltf: { file: 'model.glb', scene } });
		await assert.rejects(readCatalogModel('bad@1', root), /gltf\.scene/);
	}
	await save('model', 'bad@1', { parts: [] }, { gltf: { file: 'model.glb' } });
	await assert.rejects(readCatalogModel('bad@1', root), /несовместим/);
	await save('component', 'asset@1', undefined, { gltf: { file: 'model.glb' } });
	await assert.rejects(readCatalogModel('component:asset@1', root), /только у модели/);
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

test('ошибки правок и занятые файлы не меняют каталог', async t => {
	const { root, save } = await fixture(t);
	await save('component', 'panel@1', { type: 'box' });
	await save('model', 'source@1', { parts: [{ id: 'panel', use: 'panel' }] }, { dependencies: { panel: 'panel@1' } });
	await save('model', 'beacon@1', undefined, { gltf: { file: 'beacon.glb' } });
	const directory = join(root, 'models');
	const original = await readFile(join(directory, 'source@1.json'), 'utf8');
	const preview = join(directory, 'occupied@1.png');
	await writeFile(preview, 'existing preview');
	for (const [source, target, patch, error] of [
		['source@1', 'variant@1', { overrides: { 'unknown/part': { position: [1, 0, 0] } } }, /unknown\/part/],
		['source@1', 'variant@1', { dependencies: { panel: 'panel@2' } }, /Нет записи каталога component:panel@2/],
		['source@1', 'variant@1', { dependencies: { panel: 'panel' } }, /точная ссылка/],
		['source@1', 'variant@1', { dependencies: { unknown: 'panel@1' } }, /Нет псевдонима/],
		['source@1', 'source@1', {}, /уже существует/],
		['source@1', 'occupied@1', {}, /уже существует/],
		['source@1', '../variant@1', {}, /точная ссылка/],
		['beacon@1', 'variant@1', {}, /только для JSON-рецептов/]
	]) await assert.rejects(createCatalogVariant(source, target, patch, root), error);
	assert.deepEqual((await readdir(directory)).sort(), ['beacon@1.json', 'occupied@1.png', 'source@1.json']);
	assert.equal(await readFile(join(directory, 'source@1.json'), 'utf8'), original);
	assert.equal(await readFile(preview, 'utf8'), 'existing preview');
});
