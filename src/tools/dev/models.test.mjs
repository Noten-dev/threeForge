import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createModel, createRockGeometry, createBushGeometry } from '../../threeforge-v2_6_0.js';

// Проверка топологии по позициям, независимо от дублирования UV/нормалей.
function closedSurface(geometry) {
	const p = geometry.attributes.position, edges = new Map();
	const vertex = i => [p.getX(i), p.getY(i), p.getZ(i)].map(v => Math.round(v * 1e6)).join(',');
	const count = geometry.index ? geometry.index.count : p.count;
	const index = i => geometry.index ? geometry.index.getX(i) : i;
	for (let i = 0; i < count; i += 3) {
		const ids = [0, 1, 2].map(j => vertex(index(i + j)));
		assert.equal(new Set(ids).size, 3, 'нет вырожденных треугольников');
		for (let j = 0; j < 3; j++) {
			const a = ids[j], b = ids[(j + 1) % 3], key = [a, b].sort().join('|');
			const e = edges.get(key) || { count: 0, direction: 0 };
			e.count++; e.direction += a < b ? 1 : -1; edges.set(key, e);
		}
	}
	for (const e of edges.values()) assert.deepEqual(e, { count: 2, direction: 0 }, 'каждое ребро замкнуто с согласованным winding');
}

test('камни и кусты замкнуты, seed воспроизводим, нормали конечны', () => {
	for (const factory of [createRockGeometry, createBushGeometry]) {
		for (const seed of [1, 7, 31]) {
			const a = factory({ seed }), b = factory({ seed }), c = factory({ seed: seed + 1 });
			closedSurface(a);
			assert.deepEqual(a.attributes.position.array, b.attributes.position.array);
			assert.notDeepEqual(a.attributes.position.array, c.attributes.position.array);
			for (const value of a.attributes.normal.array) assert.ok(Number.isFinite(value));
			a.dispose(); b.dispose(); c.dispose();
		}
	}
});

test('скруглённый box: точные размеры, цельная поверхность, гладкие швы, UV', () => {
	const model = createModel({ geometry: { width: 2, height: 1, depth: 3, bevel: 0.15 } });
	const g = model.children[0].geometry;
	closedSurface(g);
	assert.deepEqual(g.boundingBox.getSize(new THREE.Vector3()).toArray(), [2, 1, 3]);
	const shared = new Map(), p = g.attributes.position, n = g.attributes.normal;
	for (let i = 0; i < p.count; i++) {
		const key = [p.getX(i), p.getY(i), p.getZ(i)].join(',');
		const normal = [n.getX(i), n.getY(i), n.getZ(i)];
		assert.ok(Math.abs(Math.hypot(...normal) - 1) < 1e-6);
		if (shared.has(key)) assert.deepEqual(normal, shared.get(key));
		shared.set(key, normal);
	}
	for (const value of g.attributes.uv.array) assert.ok(value >= 0 && value <= 1);
	model.dispose();
	const plain = createModel();
	assert.equal(plain.children[0].geometry.index.count, 36, 'bevel по умолчанию выключен');
	plain.dispose();
});

test('все типы создаются, palette и двусторонние растения включаются автоматически', () => {
	for (const type of ['box', 'sphere', 'cylinder', 'cone', 'sword', 'fist', 'tree', 'rock', 'bush', 'grass', 'flower']) {
		const model = createModel({ type, anchor: 'base', position: [2, 3, 4], scale: 2 });
		const mesh = model.children[0];
		assert.equal(mesh.material.vertexColors, mesh.geometry.hasAttribute('color'));
		assert.equal(mesh.material.side, ['grass', 'flower'].includes(type) ? THREE.DoubleSide : THREE.FrontSide);
		assert.ok(Math.abs(new THREE.Box3().setFromObject(model, true).min.y - 3) < 1e-6);
		assert.ok(mesh.castShadow && mesh.receiveShadow);
		model.dispose();
	}
});

test('детали, локальные трансформации, anchor и корневая трансформация не дублируются', () => {
	const recipe = {
		anchor: 'base', position: [5, 2, 0], scale: 2, castShadow: false,
		parts: [
			{ name: 'body', geometry: { width: 2 }, position: [1, 4, 0], rotation: [0, 0, Math.PI / 2] },
			{ name: 'top', type: 'sphere', position: [1, 6, 0], castShadow: true }
		]
	};
	const saved = JSON.stringify(recipe), model = createModel(recipe);
	const bounds = new THREE.Box3().setFromObject(model, true);
	assert.equal(bounds.min.y, 2);
	assert.equal(bounds.getCenter(new THREE.Vector3()).x, 5);
	assert.equal(model.getObjectByName('body').castShadow, false);
	assert.equal(model.getObjectByName('top').castShadow, true);
	assert.equal(JSON.stringify(recipe), saved);
	model.dispose();
	const single = createModel({ position: [3, 4, 5], scale: 2, rotation: [0, 0.5, 0] });
	assert.deepEqual(single.children[0].position.toArray(), [0, 0, 0]);
	assert.deepEqual(single.children[0].scale.toArray(), [1, 1, 1]);
	single.dispose();
});

test('dispose один раз освобождает собственные ресурсы, сохраняет внешние материалы/текстуры', () => {
	const external = new THREE.MeshStandardMaterial(), texture = new THREE.Texture();
	let externalDisposes = 0, textureDisposes = 0, ownDisposes = 0;
	external.addEventListener('dispose', () => externalDisposes++);
	texture.addEventListener('dispose', () => textureDisposes++);
	const model = createModel({ parts: [{ material: external }, { material: { map: texture } }] });
	const parent = new THREE.Group(); parent.add(model);
	for (const mesh of model.children) mesh.geometry.addEventListener('dispose', () => ownDisposes++);
	model.children[1].material.addEventListener('dispose', () => ownDisposes++);
	model.dispose(); model.dispose();
	assert.equal(ownDisposes, 3); assert.equal(externalDisposes, 0); assert.equal(textureDisposes, 0);
	assert.equal(parent.children.length, 0);
	assert.equal(external.vertexColors, false);
	external.dispose(); texture.dispose();
});

test('ошибки рецепта освобождают уже созданные ресурсы', () => {
	let disposed = 0;
	const original = THREE.BufferGeometry.prototype.dispose;
	THREE.BufferGeometry.prototype.dispose = function () { disposed++; original.call(this); };
	try {
		assert.throws(() => createModel({ parts: [{}, { type: 'unknown' }] }), /type/);
		assert.equal(disposed, 1);
		assert.throws(() => createModel({ position: [NaN, 0, 0] }), /position/);
		assert.equal(disposed, 2);
	} finally { THREE.BufferGeometry.prototype.dispose = original; }
	assert.throws(() => createModel({ parts: [] }), /parts/);
	assert.throws(() => createModel({ anchor: 'unknown' }), /anchor/);
	assert.throws(() => createModel({ geometry: { bevel: NaN } }), /bevel/);
	assert.throws(() => createModel({ type: 'sphere', geometry: { segments: Infinity } }), /segments/);
});
