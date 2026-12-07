import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
	createAnimationBudget, createModel, createRockGeometry, createBushGeometry,
	createModelSchema, validateModelRecipe, getModelPresets, getModelPreset
} from '../../threeForge.js';

test('бюджет ограничивает выборки, отдаёт слот приоритету, но не теряет время остальных', () => {
	const budget = createAnimationBudget({ maxUpdatesPerFrame: 1 });
	const updates = [];
	budget.add({ update: dt => updates.push(['far', dt]) });
	budget.add({ update: dt => updates.push(['near', dt]) }, { priority: 0.25 });
	for (let i = 0; i < 8; i++) assert.equal(budget.update(0.125), 1);
	assert.deepEqual(updates.slice(0, 3), [['near', 0.125], ['near', 0.125], ['far', 0.375]]);
	let elapsed = 0;
	for (const [actor, dt] of updates) if (actor === 'far') elapsed += dt;
	assert.equal(elapsed, 0.75);
	assert.equal(budget.update(0), 0);
	budget.dispose();
});

test('редкая выборка и отключение сохраняют время, удаление освобождает регистрацию', () => {
	const budget = createAnimationBudget({ maxUpdatesPerFrame: 2 });
	const deltas = [];
	const animator = { update: dt => deltas.push(dt) };
	const entry = budget.add(animator, { minInterval: 1 / 30 });
	for (let i = 0; i < 120; i++) assert.equal(budget.update(1 / 60), i % 2);
	assert.equal(deltas.length, 60);
	assert.ok(Math.abs(deltas.reduce((a, b) => a + b, 0) - 2) < 1e-12);
	entry.configure({ enabled: false });
	assert.equal(budget.update(0.25), 0);
	assert.equal(budget.update(0.25), 0);
	entry.configure({ enabled: true });
	assert.equal(budget.update(0.25), 1);
	assert.equal(deltas.at(-1), 0.75);
	const next = createAnimationBudget({ maxUpdatesPerFrame: 1 });
	assert.throws(() => next.add(animator), /уже зарегистрирован/);
	entry.remove();
	entry.remove();
	assert.equal(budget.size, 0);
	next.add(animator);
	next.dispose();
	budget.add(animator);
	assert.equal(budget.update(0.125), 1);
	budget.dispose();
	assert.equal(budget.update(1), 0);
});

test('бюджет не вызывает удалённую запись в текущем кадре и использует освободившийся слот', () => {
	const budget = createAnimationBudget({ maxUpdatesPerFrame: 2 });
	const calls = [];
	budget.add({ update: () => { calls.push('first'); removed.remove(); } }, { priority: 1 });
	const removed = budget.add({ update: () => calls.push('removed') });
	budget.add({ update: dt => calls.push(dt) });
	assert.equal(budget.update(0.125), 2);
	assert.deepEqual(calls, ['first', 0.125]);
	budget.dispose();
});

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

test('некорректный рецепт отклоняется до создания геометрии, сбой сборки освобождает ресурсы', () => {
	let created = 0, disposed = 0;
	const computeBounds = THREE.BufferGeometry.prototype.computeBoundingBox;
	const dispose = THREE.BufferGeometry.prototype.dispose;
	THREE.BufferGeometry.prototype.computeBoundingBox = function () { created++; computeBounds.call(this); };
	THREE.BufferGeometry.prototype.dispose = function () { disposed++; dispose.call(this); };
	try {
		assert.throws(() => createModel({ parts: [{}, { type: 'unknown' }] }), /type/);
		assert.throws(() => createModel({ position: [NaN, 0, 0] }), /position/);
		assert.equal(created, 0);
		assert.throws(() => createModel({ parts: [{}, { material: {
			get roughness() { throw new Error('material construction failed'); }
		} }] }), /material construction failed/);
		assert.equal(created, 2);
		assert.equal(disposed, 2);
	} finally {
		THREE.BufferGeometry.prototype.computeBoundingBox = computeBounds;
		THREE.BufferGeometry.prototype.dispose = dispose;
	}
	assert.throws(() => createModel({ parts: [] }), /parts/);
	assert.throws(() => createModel({ anchor: 'unknown' }), /anchor/);
	assert.throws(() => createModel({ geometry: { bevel: NaN } }), /bevel/);
	assert.throws(() => createModel({ type: 'sphere', geometry: { segments: Infinity } }), /segments/);
});

test('вложенные parts: иерархия, имена, мировые трансформации, каскад теней и материалов', () => {
	const model = createModel({
		castShadow: false,
		materials: { wood: { color: 0x8a6238 } },
		parts: [
			{
				name: 'root', position: [0, 1, 0], material: 'wood', parts: [
					{
						name: 'child', position: [0, 0.5, 0], parts: [
							{ name: 'leaf', type: 'sphere', geometry: { radius: 0.2 }, position: [0, 0.4, 0], castShadow: true }
						]
					}
				]
			}
		]
	});
	const root = model.getObjectByName('root');
	const child = model.getObjectByName('child');
	const leaf = model.getObjectByName('leaf');
	assert.ok(root.isGroup === true && child.isGroup === true && leaf.isMesh === true);
	assert.equal(leaf.parent, child);
	assert.equal(child.parent, root);
	assert.ok(child.isGroup === true, 'деталь с parts — подгруппа без собственной геометрии');
	const wp = new THREE.Vector3();
	leaf.getWorldPosition(wp);
	assert.deepEqual(wp.toArray().map(v => +v.toFixed(6)), [0, 1.9, 0]);
	assert.equal(leaf.material.color.getHex(), 0x8a6238, 'материал палитры унаследован от предка');
	assert.equal(leaf.castShadow, true, 'деталь переопределила каскад');
	assert.equal(model.children.length, 1);
	model.dispose();
	assert.throws(() => createModel({ parts: [{ name: 'g', type: 'box', parts: [{}] }] }), /parts\[0\]\(g\).*type недопустим/);
	assert.throws(() => createModel({ parts: [{ parts: [] }] }), /parts\[0\]\.parts.*непустой/);
});

test('mirror: точное отражение позиции/euler/масштаба, общие ресурсы, имена осей', () => {
	const model = createModel({
		parts: [
			{ name: 'eye', type: 'box', position: [0.2, 0.5, 0.3], rotation: [0.3, 0.5, 0.7], mirror: 'x' },
			{ name: 'pair', type: 'box', position: [0.2, 0, 0], mirror: ['x', 'z'] }
		]
	});
	const eye = model.getObjectByName('eye');
	const mirrored = model.getObjectByName('eye_mirror');
	assert.deepEqual(mirrored.position.toArray(), [-0.2, 0.5, 0.3]);
	assert.deepEqual(mirrored.rotation.toArray().slice(0, 3).map(v => +v.toFixed(6)), [0.3, -0.5, -0.7]);
	assert.deepEqual(mirrored.scale.toArray(), [-1, 1, 1]);
	assert.ok(mirrored.matrixWorld.determinant() < 0, 'отрицательный детерминант — three учтёт winding');
	assert.equal(mirrored.geometry, eye.geometry);
	assert.equal(mirrored.material, eye.material);
	assert.ok(model.getObjectByName('pair_mirror_x') !== undefined);
	assert.ok(model.getObjectByName('pair_mirror_z') !== undefined);
	assert.equal(model.getObjectByName('pair_mirror_x_mirror_z'), undefined, 'одна копия на ось');
	model.dispose();
});

test('repeat line/circle: количество, шаги, ориентация, спираль, общие ресурсы', () => {
	const line = createModel({
		parts: [{ name: 'step', type: 'box', repeat: { count: 4, mode: 'line', step: [0, 0.25, 0.3] } }]
	});
	assert.equal(line.children.length, 4);
	const last = line.getObjectByName('step_3');
	assert.ok(Math.abs(last.position.y - 0.75) < 1e-9 && Math.abs(last.position.z - 0.9) < 1e-9);
	assert.equal(last.geometry, line.getObjectByName('step').geometry);
	line.dispose();

	const ring = createModel({
		parts: [{ name: 'tooth', type: 'box', position: [1, 0, 0], repeat: { count: 4, mode: 'circle', axis: 'y' } }]
	});
	const t1 = ring.getObjectByName('tooth_1');
	assert.ok(Math.abs(t1.position.x) < 1e-6 && Math.abs(t1.position.z + 1) < 1e-6, 'поворот на 90° вокруг Y');
	assert.ok(Math.abs(t1.rotation.y - Math.PI / 2) < 1e-6, 'orient доворачивает копию');
	ring.dispose();

	const helix = createModel({
		parts: [{ name: 'h', type: 'box', position: [1, 0, 0], repeat: { count: 3, mode: 'circle', axis: 'y', step: [0, 0.5, 0] } }]
	});
	const h2 = helix.getObjectByName('h_2');
	assert.ok(Math.abs(h2.position.y - 1) < 1e-9, 'step в circle даёт спираль');
	helix.dispose();

	assert.throws(() => createModel({ parts: [{ repeat: { count: 3 } }] }), /repeat\.step/);
	assert.throws(() => createModel({ parts: [{ repeat: { count: 2, mode: 'circle', arc: 0 } }] }), /repeat\.arc/);
	assert.throws(() => createModel({ parts: [{ repeat: { count: 2, mode: 'line', step: [0, 1, 0], foo: 1 } }] }), /неизвестное поле/);
});

test('палитра materials: разделение, color-уточнение, шорткат color, dispose без дублей', () => {
	const model = createModel({
		materials: { wood: { color: 0x8a6238, roughness: 0.9 } },
		parts: [
			{ name: 'a', material: 'wood' },
			{ name: 'b', material: 'wood' },
			{ name: 'c', material: 'wood', color: 0xff0000 }
		]
	});
	const a = model.getObjectByName('a'), b = model.getObjectByName('b'), c = model.getObjectByName('c');
	assert.equal(a.material, b.material, 'одно имя палитры — один экземпляр');
	assert.notEqual(a.material, c.material, 'color создаёт отдельный материал');
	assert.equal(a.material.color.getHex(), 0x8a6238);
	assert.equal(c.material.color.getHex(), 0xff0000);
	let disposedMaterials = 0;
	a.material.addEventListener('dispose', () => disposedMaterials++);
	c.material.addEventListener('dispose', () => disposedMaterials++);
	model.dispose();
	assert.equal(disposedMaterials, 2, 'каждый созданный материал освобождён один раз');

	const single = createModel({ type: 'sphere', color: 0x00ff00 });
	assert.equal(single.children[0].material.color.getHex(), 0x00ff00);
	single.dispose();

	const external = new THREE.MeshStandardMaterial();
	assert.throws(() => createModel({ material: external, parts: [{ color: 0xff0000 }] }), /color/);
	external.dispose();
	assert.throws(() => createModel({ parts: [{ material: 'missing' }] }), /materials/);
});

test('новые примитивы: torus/capsule/plane/lathe/extrude/tube — размеры, нормали, ошибки', () => {
	const torus = createModel({ type: 'torus', geometry: { radius: 1, tube: 0.2, radialSegments: 8 } });
	const tb = new THREE.Box3().setFromObject(torus, true);
	assert.ok(Math.abs(tb.max.x - 1.2) < 1e-6 && Math.abs(tb.max.y - 1.2) < 1e-6, 'кольцо в плоскости XY радиус+tube');
	assert.ok(Math.abs(tb.max.z - 0.2) < 1e-6, 'толщина tube по Z');
	torus.dispose();

	const capsule = createModel({ type: 'capsule', geometry: { radius: 0.25, length: 0.5 } });
	assert.ok(Math.abs(new THREE.Box3().setFromObject(capsule, true).max.y - 0.5) < 1e-6, 'высота = length + 2·radius');
	capsule.dispose();

	const plane = createModel({ type: 'plane' });
	assert.equal(plane.children[0].material.side, THREE.DoubleSide, 'plane автоматически DoubleSide');
	plane.dispose();

	const lathe = createModel({ type: 'lathe', geometry: { points: [[0, 0], [0.5, 0], [0.4, 1]] } });
	const lb = new THREE.Box3().setFromObject(lathe, true);
	assert.ok(Math.abs(lb.max.y - 1) < 1e-6 && Math.abs(lb.max.z - 0.5) < 1e-6);
	lathe.dispose();

	const extrude = createModel({ type: 'extrude', geometry: { points: [[0, 0], [1, 0], [0.5, 0.8]], depth: 0.5 } });
	const eb = new THREE.Box3().setFromObject(extrude, true);
	assert.ok(Math.abs(eb.max.z - 0.5) < 1e-6 && Math.abs(eb.max.x - 1) < 1e-6);
	extrude.dispose();

	const tube = createModel({ type: 'tube', geometry: { points: [[0, 0, 0], [1, 0.5, 0], [2, 0, 0.3]], radius: 0.05 } });
	const tug = tube.children[0].geometry;
	assert.ok(Array.from(tug.attributes.normal.array).every(Number.isFinite));
	assert.ok(new THREE.Box3().setFromObject(tube, true).max.x > 1.9);
	tube.dispose();

	assert.throws(() => createModel({ type: 'lathe', geometry: { points: [[-1, 0], [0.5, 1]] } }), /отрицательным/);
	assert.throws(() => createModel({ type: 'lathe' }), /points/);
	assert.throws(() => createModel({ type: 'extrude', geometry: { points: [[0, 0], [1, 1]] } }), /3\.\.256/);
	assert.throws(() => createModel({ type: 'tube', geometry: { points: [[0, 0, 0], [1, NaN, 0]] } }), /points\[1\]/);
	assert.throws(() => createModel({ type: 'torus', geometry: { tube: 0 } }), /tube/);
});

// Объём замкнутой поверхности через сумму ориентированных тетраэдров:
// при вывернутом winding зеркальных копий знак части треугольников меняется.
function signedVolume(geometry) {
	const p = geometry.attributes.position;
	const v0 = new THREE.Vector3(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), cross = new THREE.Vector3();
	let total = 0;
	const index = geometry.index?.array;
	for (let i = 0; i < (index?.length ?? p.count); i += 3) {
		v0.fromBufferAttribute(p, index?.[i] ?? i);
		v1.fromBufferAttribute(p, index?.[i + 1] ?? i + 1);
		v2.fromBufferAttribute(p, index?.[i + 2] ?? i + 2);
		cross.crossVectors(v1, v2);
		total += v0.dot(cross) / 6;
	}
	return total;
}

test('extrude: два сквозных отверстия, оба направления обхода и фаска', () => {
	const points = [[-3, -2], [-3, 2], [3, 2], [3, -2]];
	const hole = [[-2, -1], [-2, 1], [-1, 1], [-1, -1], [-2, -1]];
	const other = [[1, -1], [2, -1], [2, 1], [1, 1]];
	for (const reverse of [false, true]) {
		for (const bevel of [0, 0.1]) {
			const geometry = { points: reverse ? points.toReversed() : points, holes: [hole, other], depth: 0.5, bevel };
			const model = createModel({ type: 'extrude', geometry });
			const mesh = model.children[0];
			const ray = (origin, direction) => new THREE.Raycaster(new THREE.Vector3(...origin), new THREE.Vector3(...direction)).intersectObject(mesh);
			closedSurface(mesh.geometry);
			for (const x of [-1.5, 1.5]) {
				assert.equal(ray([x, 0, 1], [0, 0, -1]).length, 0);
				assert.equal(ray([x, 0, -1], [0, 0, 1]).length, 0);
			}
			assert.ok(ray([0, 0, 1], [0, 0, -1]).length > 0, 'перемычка между отверстиями остаётся');
			const wall = ray([-1.5, 0, 0.25], [1, 0, 0])[0];
			assert.ok(wall && Math.abs(wall.point.x - (-1 - bevel)) < 1e-6, 'стенка отверстия видна изнутри; фаска сужает вырез в середине');
			if (bevel === 0) assert.ok(Math.abs(signedVolume(mesh.geometry) - 10) < 1e-6);
			model.dispose();
		}
	}
});

test('extrude: валидатор различает некорректные границы отверстий', () => {
	const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
	const points = rect(0, 0, 6, 6);
	for (const [holes, error] of [
		[[rect(7, 1, 8, 2)], /holes\[0\].*внутри/],
		[[rect(0, 1, 2, 2)], /holes\[0\].*внутри/],
		[[rect(5, 1, 7, 2)], /holes\[0\].*внутри/],
		[[rect(1, 1, 3, 3), rect(3, 2, 4, 4)], /holes\[1\].*holes\[0\]/],
		[[rect(1, 1, 3, 3), rect(2, 2, 4, 4)], /holes\[1\].*holes\[0\]/],
		[[rect(1, 1, 5, 5), rect(2, 2, 4, 4)], /holes\[1\].*holes\[0\]/],
		[[[[1, 1], [3, 3], [1, 3], [3, 1]]], /holes\[0\].*самого себя/],
		[[[[1, 1], [2, Infinity], [3, 1]]], /holes\[0\]\[1\]/]
	]) {
		const recipe = { type: 'extrude', geometry: { points, holes } };
		assert.match(validateModelRecipe(recipe).errors.join(), error);
		assert.throws(() => createModel(recipe), error);
	}
});

test('loft: три смещённых сечения, правильные торцы и открытый вариант', () => {
	const profile = (x, y, s) => [[x, y], [x + 2 * s, y], [x + 2 * s, y + s], [x + s, y + s], [x + s, y + 2 * s], [x, y + 2 * s]];
	const sections = [{ z: -1, points: profile(-2, -1, 1) }, { z: 0, points: profile(1, -2, 1) }, { z: 2, points: profile(2, 0, 0.5) }];
	for (const reverse of [false, true]) {
		const rings = sections.map(({ z, points }, i) => ({ z, points: reverse ? points.toReversed() : i === 1 ? [...points, points[0]] : points }));
		for (const caps of [undefined, false]) {
			const model = createModel({ type: 'loft', geometry: { sections: rings, caps } });
			const mesh = model.children[0];
			assert.deepEqual(new THREE.Box3().setFromObject(model, true).min.toArray(), [-2, -2, -1]);
			assert.deepEqual(new THREE.Box3().setFromObject(model, true).max.toArray(), [3, 1, 2]);
			assert.ok(mesh.geometry.attributes.normal.array.every(Number.isFinite));
			assert.ok(mesh.geometry.attributes.uv.array.every(Number.isFinite));
			const ray = (x, y, z, dz) => new THREE.Raycaster(new THREE.Vector3(x, y, z), new THREE.Vector3(0, 0, dz), 0, 0.02).intersectObject(mesh)[0];
			const top = ray(2.2, 0.25, 2.01, -1), bottom = ray(-1.75, -0.75, -1.01, 1);
			assert.equal(ray(2.75, 0.75, 2.01, -1), undefined, 'вырез в вогнутом торце остаётся');
			if (caps === false) {
				assert.equal(top, undefined);
				assert.equal(bottom, undefined);
				assert.equal(mesh.geometry.index.count / 3, 24);
			} else {
				assert.equal(top?.face.normal.z, 1);
				assert.equal(bottom?.face.normal.z, -1);
				closedSurface(mesh.geometry);
				assert.ok(Math.abs(signedVolume(mesh.geometry) - 6.5) < 1e-6);
			}
			model.dispose();
		}
	}
});

test('loft: валидация сечений до сборки и бюджет обеих форм с копиями', () => {
	const points = [[0, 0], [1, 0], [1, 1], [0, 1]];
	const first = { z: 0, points };
	for (const [sections, error] of [
		[undefined, /sections: обязательный/],
		[[first], /sections: массив/],
		[[first, { points }], /sections\[1\]\.z: обязательный/],
		[[first, { z: Infinity, points }], /sections\[1\]\.z: ожидается/],
		[[first, { z: 1, points, extra: true }], /sections\[1\]\.extra/],
		[[first, { z: 0, points }], /sections\[1\]\.z.*возрастания/],
		[[first, { z: -1, points }], /sections\[1\]\.z.*возрастания/],
		[[first, { z: 1, points: points.slice(0, 3) }], /sections\[1\]\.points.*число вершин/],
		[[first, { z: 1, points: points.toReversed() }], /sections\[1\]\.points.*обхода/],
		[[first, { z: 1, points: [[0, 0], [1, 0], [2, 0], [1, 1]] }], /sections\[1\]\.points.*коллинеарные/]
	]) {
		const recipe = { type: 'loft', geometry: { sections } };
		assert.match(validateModelRecipe(recipe).errors.join(), error);
		assert.throws(() => createModel(recipe), error);
	}
	const circle = radius => Array.from({ length: 64 }, (_, i) => {
		const angle = i * Math.PI / 32;
		return [radius * Math.cos(angle), radius * Math.sin(angle)];
	});
	const ring = circle(2);
	const repeat = { count: 1024, step: [3, 0, 0] };
	const extrude = { type: 'extrude', geometry: { points: ring }, repeat };
	assert.equal(validateModelRecipe({ parts: [extrude] }).ok, true);
	extrude.geometry.holes = [circle(1)];
	const loft = { type: 'loft', geometry: { sections: Array.from({ length: 5 }, (_, z) => ({ z, points: ring })) }, repeat };
	for (const part of [extrude, loft]) {
		assert.match(validateModelRecipe({ parts: [part] }).errors.join(), /бюджет треугольников/);
	}
});

test('merge: один меш на материал, winding зеркальных копий, bounds и dispose', () => {
	const recipe = {
		materials: { m: { color: 0xff0000 } },
		parts: [
			{ name: 'a', type: 'box', material: 'm' },
			{ name: 'b', type: 'sphere', position: [1.5, 0, 0], material: 'm' },
			{ name: 'c', type: 'box', position: [-1.5, 0, 0], material: 'm', mirror: 'x' },
			{ name: 'd', type: 'cone', position: [0, 2, 0] }
		]
	};
	const plain = createModel(recipe);
	const merged = createModel({ ...recipe, merge: true });
	assert.equal(merged.children.length, 2, 'два материала — два меша');
	assert.ok(merged.getObjectByName('a')?.isMesh && merged.getObjectByName('d')?.isMesh);
	const b1 = new THREE.Box3().setFromObject(plain, true);
	const b2 = new THREE.Box3().setFromObject(merged, true);
	for (const key of ['min', 'max']) {
		assert.deepEqual(b2[key].toArray().map(v => +v.toFixed(6)), b1[key].toArray().map(v => +v.toFixed(6)));
	}
	plain.dispose(); merged.dispose();

	const mirroredBox = createModel({
		merge: true,
		parts: [{ name: 'q', type: 'box', geometry: { width: 2, height: 2, depth: 2 }, position: [1, 0, 0], mirror: 'x' }]
	});
	assert.equal(mirroredBox.children.length, 1);
	const volume = signedVolume(mirroredBox.children[0].geometry);
	assert.ok(Math.abs(volume - 16) < 1e-3, 'два куба 2×2×2 = 16, winding корректен: ' + volume);
	mirroredBox.dispose();

	const withAnchor = createModel({ merge: true, anchor: 'base', parts: [{ type: 'box', position: [0, 3, 0] }, { type: 'sphere', position: [1, 3, 0] }] });
	assert.ok(Math.abs(new THREE.Box3().setFromObject(withAnchor, true).min.y) < 1e-6, 'anchor применяется до слияния');
	withAnchor.dispose();
});

test('merge сохраняет несовместимые меши и однократно освобождает общую геометрию копий', () => {
	const common = new THREE.MeshStandardMaterial();
	const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5 });
	const freed = [];
	const dispose = THREE.BufferGeometry.prototype.dispose;
	THREE.BufferGeometry.prototype.dispose = function () { freed.push(this); dispose.call(this); };
	let model;
	try {
		model = createModel({
			merge: true, material: common,
			parts: [
				{ name: 'island', position: [1, 0, 0], parts: [
					{ name: 'boxes', mirror: 'x', repeat: { count: 2, step: [0, 0, 2] } },
					{ name: 'grass', type: 'grass', position: [0, 0, 3] }
				] },
				{ name: 'no-shadow', castShadow: false },
				{ name: 'glass', material: glass, repeat: { count: 2, step: [0, 0, 1] } }
			]
		});
		const boxes = model.getObjectByName('boxes');
		const grass = model.getObjectByName('grass');
		const noShadow = model.getObjectByName('no-shadow');
		assert.ok(boxes.geometry.hasAttribute('uv'));
		assert.equal(boxes.geometry.index.count, 4 * 36);
		assert.equal(grass.geometry.hasAttribute('uv'), false);
		assert.deepEqual(grass.getWorldPosition(new THREE.Vector3()).toArray(), [1, 0, 3]);
		assert.equal(noShadow.castShadow, false);
		assert.equal(model.getObjectByName('glass_1').material, glass);
		assert.deepEqual(freed.map(geometry => geometry.index?.count), [36], 'одна исходная геометрия на четыре копии');
		const live = new Set([boxes, grass, noShadow, model.getObjectByName('glass')].map(mesh => mesh.geometry));
		model.dispose();
		assert.equal(freed.length, live.size + 1);
		for (const geometry of live) assert.equal(freed.filter(g => g === geometry).length, 1);
	} finally {
		model?.dispose();
		THREE.BufferGeometry.prototype.dispose = dispose;
		glass.dispose();
		common.dispose();
	}
});

test('merge: неиндексированные отражения, смешанные индексы и выход за Uint16', () => {
	const extrude = { type: 'extrude', geometry: { points: [[0, 0], [1, 0], [0, 1]], depth: 2 },
		position: [2, 0, 0], mirror: 'x', material: 'solid' };
	const materials = { solid: {} };
	for (const indexed of [false, true]) {
		const model = createModel({ merge: true, materials, parts: indexed
			? [extrude, { material: 'solid' }] : [extrude] });
		try {
			assert.equal(model.children.length, 1);
			const geometry = model.children[0].geometry;
			assert.ok(Math.abs(signedVolume(geometry) - (indexed ? 3 : 2)) < 1e-6);
		} finally { model.dispose(); }
	}
	const wide = createModel({ merge: true, materials, parts: [{ material: 'solid',
		type: 'plane', geometry: { widthSegments: 64, heightSegments: 64 }, repeat: { count: 16, step: [1, 0, 0] } }] });
	try {
		const { index } = wide.children[0].geometry;
		assert.equal(index.count, 16 * 64 * 64 * 6);
		assert.ok(index.array.some(vertex => vertex >= 65535));
	} finally { wide.dispose(); }
});

test('createModelSchema: JSON-safe, заморожена, покрывает типы и пресеты', () => {
	const schema = createModelSchema();
	const json = JSON.stringify(schema);
	assert.ok(json.length > 1000);
	assert.equal(schema.version, 3);
	for (const type of ['box', 'sphere', 'cylinder', 'cone', 'torus', 'capsule', 'plane', 'lathe', 'extrude', 'loft', 'tube', 'tree', 'rock', 'bush', 'grass', 'flower', 'sword', 'fist']) {
		assert.ok(schema.types[type] !== undefined, 'тип ' + type);
	}
	assert.equal(schema.types.box.params.width.default, 1);
	assert.equal(schema.types.lathe.params.points.type, 'points[x,y]');
	assert.equal(schema.types.lathe.params.points.nonNegativeX, true);
	assert.equal(schema.types.extrude.params.holes.items.type, 'points[x,y]');
	assert.equal(schema.types.loft.params.sections.items.fields.z.required, true);
	assert.equal(schema.types.loft.params.caps.default, true);
	for (const { name } of getModelPresets()) assert.ok(schema.presets[name] !== undefined, 'описание пресета ' + name);
	assert.throws(() => { schema.types.box.params.width.default = 5; }, TypeError);
	assert.equal(getModelPreset('house').name, 'house');
	assert.throws(() => getModelPreset('nope'), /preset/);
	const copy = getModelPreset('house');
	copy.name = 'changed';
	assert.equal(getModelPreset('house').name, 'house', 'getModelPreset возвращает копию');
});

test('validateModelRecipe: собирает все ошибки с путями, ok для валидных рецептов', () => {
	assert.equal(validateModelRecipe({}).ok, true);
	assert.equal(validateModelRecipe({ type: 'box', geometry: { width: 2 }, color: 0xff0000 }).ok, true);
	assert.equal(validateModelRecipe({ preset: 'windmill' }).ok, true);
	assert.equal(validateModelRecipe({ materials: { m: {} }, parts: [{ material: 'm', mirror: 'x', repeat: { count: 3, mode: 'line', step: [1, 0, 0] } }] }).ok, true);
	assert.deepEqual(validateModelRecipe([]), { ok: false, errors: ['recipe: ожидается объект'] });

	const r = validateModelRecipe({
		unknown: 1,
		parts: [
			{ type: 'nope' },
			{ geometry: { bevel: -1 } },
			{ mirror: 'q' },
			{ repeat: { count: 2, mode: 'circle', arc: 0 } },
			{ scale: [1, 2] },
			{ material: 'wood' },
			{ parts: [] },
			{ type: 'lathe', geometry: { points: [[-1, 0], [0.5, 1]] } }
		]
	});
	assert.equal(r.ok, false);
	const joined = r.errors.join('\n');
	for (const needle of ['неизвестное поле "unknown"', 'parts[0].type', 'parts[1].geometry.bevel', 'parts[2].mirror', 'parts[3].repeat.arc', 'parts[4].scale', 'parts[5].material', 'parts[6].parts', 'parts[7].geometry.points[0].x']) {
		assert.ok(joined.includes(needle), 'ошибка для ' + needle + ' в:\n' + joined);
	}

	const presetBad = validateModelRecipe({ preset: 'house', materials: { wall: 5 } });
	assert.equal(presetBad.ok, false);
	assert.ok(presetBad.errors.join('\n').includes('materials.wall'));
	assert.deepEqual(validateModelRecipe({ preset: 'nope' }).errors.length, 1);
});

test('пресеты: валидны, детерминированы, стоят на земле, переопределяются', () => {
	const presets = getModelPresets();
	assert.ok(presets.length >= 8);
	for (const { name } of presets) {
		assert.equal(validateModelRecipe({ preset: name }).ok, true, 'рецепт ' + name);
		const a = createModel({ preset: name });
		const b = createModel({ preset: name });
		const va = [], vb = [];
		a.traverse(o => { if (o.isMesh === true) va.push(...o.geometry.attributes.position.array.slice(0, 9)); });
		b.traverse(o => { if (o.isMesh === true) vb.push(...o.geometry.attributes.position.array.slice(0, 9)); });
		assert.deepEqual(va, vb, name + ' детерминирован');
		assert.ok(Math.abs(new THREE.Box3().setFromObject(a, true).min.y) < 1e-6, name + ' стоит на y=0');
		a.dispose(); b.dispose();
	}

	const house = createModel({ preset: 'house', materials: { wall: { roughness: 0.5 } }, scale: 2 });
	const walls = house.getObjectByName('walls');
	assert.equal(walls.material.color.getHex(), 0xd9c9a8, 'палитра пресета сохранена');
	assert.equal(walls.material.roughness, 0.5, 'переопределение палитры применено');
	assert.deepEqual(house.scale.toArray(), [2, 2, 2]);
	house.dispose();

	const stub = createModel({ preset: 'house', parts: [{ name: 'only', type: 'sphere' }] });
	assert.equal(stub.children.length, 1, 'parts заменяют пресет целиком');
	stub.dispose();

	const original = getModelPreset('torch');
	original.parts.length = 1;
	assert.equal(getModelPreset('torch').parts.length, 5, 'правка копии не влияет на пресет');
});

test('ошибки сборки содержат путь детали', () => {
	assert.throws(() => createModel({ parts: [{ name: 'ok' }, { name: 'bad', type: 'unknown' }] }), /parts\[1\]\(bad\).*type/);
	assert.throws(() => createModel({ parts: [{ name: 'g', parts: [{ geometry: { bevel: NaN } }] }] }), /parts\[0\]\(g\)\.parts\[0\].*bevel/);
	assert.throws(() => createModel({ preset: 'nope' }), /preset/);
	assert.throws(() => createModel({ parts: [{ name: 'x', repeat: { count: 3 } }] }), /repeat\.step/);
	assert.throws(() => createModel({ parts: [{ mirror: [] }] }), /mirror/);
});

test('ревизия: дефолты типов совпадают со схемой; mirror без дублей осей; color против экземпляра в палитре', () => {
	// lathe: дефолт segments = 20 и в сборщике, и в схеме → (20+1) * точек вершин.
	const lathe = createModel({ type: 'lathe', geometry: { points: [[0, 0], [0.5, 0], [0.4, 1]] } });
	assert.equal(lathe.children[0].geometry.attributes.position.count, 21 * 3);
	lathe.dispose();
	assert.equal(createModelSchema().types.lathe.params.segments.default, 20);
	assert.throws(() => createModel({ type: 'lathe', geometry: { points: [[0, 0], [1, 1]], segments: 999 } }), /segments/);
	const wrongGeometry = { type: 'extrude', geometry: { points: [[0, 0], [1, 0], [0.5, 1]], segments: 8 } };
	assert.match(validateModelRecipe(wrongGeometry).errors.join(), /geometry\.segments/);
	assert.throws(() => createModel(wrongGeometry), /geometry\.segments/);
	// Дубли осей mirror не создают одинаковых копий.
	const dup = createModel({ parts: [{ name: 'p', mirror: ['x', 'x'] }] });
	assert.equal(dup.children.length, 2);
	assert.equal(dup.children[1].name, 'p_mirror');
	dup.dispose();

	// color против экземпляра THREE.Material в палитре — ошибка, а не тихий игнор.
	const instance = new THREE.MeshStandardMaterial();
	assert.throws(() => createModel({ materials: { m: instance }, parts: [{ material: 'm', color: 0xff0000 }] }), /color/);
	instance.dispose();
});

test('components: вложенные ссылки, замена полей, repeat/mirror и неизменность рецепта', () => {
	const recipe = { components: {
		panel: { type: 'box', geometry: { width: 2 }, position: [9, 0, 0] },
		module: { parts: [{ use: 'panel', name: 'panel', position: [1, 0, 0] }] }
	}, parts: [{ use: 'module', name: 'module', position: [3, 0, 0], mirror: 'x', repeat: { count: 2, step: [0, 2, 0] } }] };
	const saved = JSON.stringify(recipe);
	assert.equal(validateModelRecipe(recipe).ok, true);
	const model = createModel(recipe);
	assert.equal(model.children.length, 4);
	assert.equal(model.getObjectByName('module').getObjectByName('panel').getWorldPosition(new THREE.Vector3()).x, 4);
	assert.equal(JSON.stringify(recipe), saved);
	model.dispose(); model.dispose();
});

test('components: отсутствующие ссылки, циклы, ошибочные определения и лимит глубины', () => {
	for (const recipe of [
		{ parts: [{ use: 'missing' }] },
		{ components: {}, parts: [{ use: 'missing' }] },
		{ components: { a: { use: 'b' }, b: { parts: [{ use: 'a' }] } }, parts: [{ type: 'box' }] },
		{ components: { a: { typo: true } }, parts: [{ use: 'a' }] },
		{ components: { a: null }, parts: [{ type: 'box' }] },
		{ components: { a: { parts: [] } }, parts: [{ use: 'a' }] }
	]) {
		assert.equal(validateModelRecipe(recipe).ok, false, JSON.stringify(recipe));
		assert.throws(() => createModel(recipe));
	}
	assert.match(validateModelRecipe({ components: { wide: { parts: Array.from({ length: 10001 }, () => ({ type: 'box' })) } }, parts: [{ use: 'wide' }] }).errors.join(), /лимит/);
	let part = { type: 'box' };
	for (let i = 0; i < 70; i++) part = { parts: [part] };
	assert.match(validateModelRecipe({ components: { deep: part }, parts: [{ use: 'deep' }] }).errors.join(), /лимит/);
});

test('components: внешние материалы сохраняют идентичность и владение', () => {
	const material = new THREE.MeshStandardMaterial();
	let disposed = 0; material.addEventListener('dispose', () => disposed++);
	const model = createModel({ components: { a: { material } }, parts: [{ use: 'a' }, { use: 'a', position: [2, 0, 0] }] });
	assert.equal(model.children[0].material, material);
	assert.equal(model.children[1].material, material);
	model.dispose(); assert.equal(disposed, 0); material.dispose();
});

test('адресная правка rover по ID изменяет колею и все копии, но не пресет', () => {
	const base = createModel({ preset: 'rover' });
	const options = JSON.parse(`{
		"preset": "rover",
		"overrides": {
			"axle/wheel": { "position": [1.05, 0, 0] },
			"axle/wheel/tire": { "geometry": { "tube": 0.16 }, "material": "metal" }
		}
	}`);
	assert.deepEqual(validateModelRecipe(options), { ok: true, errors: [] });
	const variant = createModel(options);
	try {
		for (const [model, halfTrack, tube] of [[base, 0.85, 0.12], [variant, 1.05, 0.16]]) {
			const axles = model.children.filter(node => node.userData.modelPartId === 'axle');
			assert.equal(axles.length, 3);
			for (const axle of axles) {
				const wheels = axle.children.filter(node => node.userData.modelPartId === 'wheel');
				assert.deepEqual(wheels.map(wheel => wheel.position.x), [halfTrack, -halfTrack]);
				for (const wheel of wheels) {
					const tire = wheel.children.find(node => node.userData.modelPartId === 'tire');
					assert.equal(tire.geometry.parameters.radius, 0.3);
					assert.equal(tire.geometry.parameters.tube, tube);
					assert.equal(tire.material.color.getHex(), model === variant ? 0x96b5c4 : 0x252c35);
				}
			}
		}
		assert.ok(new THREE.Box3().setFromObject(variant, true).getSize(new THREE.Vector3()).x
			> new THREE.Box3().setFromObject(base, true).getSize(new THREE.Vector3()).x);
		assert.equal(getModelPreset('rover').components.wheel.parts.find(part => part.id === 'tire').geometry.tube, 0.12);
	} finally { base.dispose(); variant.dispose(); }
});

test('правки экземпляра изолированы; корневой путь не зависит от порядка или имён', () => {
	const recipe = {
		components: { module: { id: 'template', parts: [
			{ id: 'spacer', name: 'same' },
			{ id: 'panel', name: 'same', geometry: { width: 2, depth: 3 } }
		] } },
		parts: [
			{ use: 'module', id: 'left', overrides: { panel: { geometry: { width: 4 }, rotation: [0, 0.5, 0] } } },
			{ use: 'module', id: 'right' },
			{ use: 'module' }, { use: 'module' }
		],
		overrides: { 'left/panel': { geometry: { depth: 5 }, scale: [2, 1, 1] } }
	};
	recipe.components.module.parts.reverse();
	recipe.components.module.parts[0].name = 'renamed';
	const saved = JSON.stringify(recipe);
	const model = createModel(recipe);
	try {
		const [left, right, ...anonymous] = model.children;
		const panel = group => group.children.find(child => child.userData.modelPartId === 'panel');
		assert.equal(panel(left).geometry.parameters.width, 4);
		assert.equal(panel(left).geometry.parameters.depth, 5);
		assert.equal(panel(left).rotation.y, 0.5);
		assert.equal(panel(left).scale.x, 2);
		for (const group of [right, ...anonymous]) {
			assert.equal(panel(group).geometry.parameters.width, 2);
			assert.equal(panel(group).geometry.parameters.depth, 3);
			assert.equal(panel(group).rotation.y, 0);
			assert.equal(panel(group).scale.x, 1);
		}
		assert.ok(anonymous.every(group => group.userData.modelPartId === undefined));
		assert.equal(JSON.stringify(recipe), saved);
	} finally { model.dispose(); }
});

test('адресные правки отклоняют ошибочные пути и поля и учитываются в бюджете', () => {
	const part = { id: 'panel', type: 'plane', repeat: { count: 10, step: [1, 0, 0] } };
	for (const [recipe, error] of [
		[{ parts: [{ id: 'a/b' }] }, /\.id/],
		[{ parts: [part, part] }, /повторяющийся ID/],
		[{ parts: [part, part], overrides: { panel: { scale: 2 } } }, /неоднозначный ID/],
		[{ parts: [part], overrides: { panel_1: { scale: 2 } } }, /overrides\["panel_1"\].*не найден/],
		[{ parts: [part], overrides: { 'panel/': { scale: 2 } } }, /ожидается путь/],
		[{ parts: [part], overrides: { 'panel/child': { scale: 2 } } }, /не найден/],
		[{ parts: [part], overrides: { panel: { id: 'other' } } }, /\.id: поле нельзя/],
		[{ parts: [part], overrides: { panel: null } }, /правка должна быть объектом/],
		[{ parts: [part], overrides: { panel: { geometry: [] } } }, /\.geometry: ожидается объект/],
		[{ parts: [part], overrides: { panel: { material: 'missing' } } }, /\.material.*missing/],
		[{ parts: [{ ...part, overrides: {} }] }, /overrides: требуется use/],
		[{ parts: [{ use: 'a', overrides: { panel: {} } }], components: { a: {} } }, /overrides\["panel"\].*не найден/],
		[{ parts: [{ ...part, repeat: { ...part.repeat, count: 62 } }],
			overrides: { panel: { geometry: { widthSegments: 64, heightSegments: 64 } } } }, /бюджет треугольников/]
	]) {
		const check = validateModelRecipe(recipe);
		assert.equal(check.ok, false);
		assert.match(check.errors.join('; '), error);
		assert.throws(() => createModel(recipe), { message: 'createModel: ' + check.errors.join('; ') });
	}
	const model = createModel({ parts: [part], overrides: { panel: { geometry: { width: 3 } } } });
	try { assert.equal(model.children[0].geometry.parameters.width, 3); }
	finally { model.dispose(); }
});

test('валидация и сборка одинаково отклоняют пропуски и несовместимые параметры', () => {
	const external = new THREE.MeshStandardMaterial();
	try {
		for (const [recipe, error] of [
			...['lathe', 'extrude', 'tube'].map(type => [{ type }, /geometry\.points/]),
			[{ type: 'cylinder', geometry: { radiusTop: 0, radiusBottom: 0 } }, /geometry.*radiusTop.*radiusBottom/],
			[{ position: [0, , 0] }, /position/],
			[{ type: 'tube', geometry: { points: [[0, , 0], [1, 0, 0]] } }, /points\[0\]/],
			[{ material: external, color: 0xff0000 }, /^color:/],
			[{ material: external, parts: [{ parts: [{ color: 0xff0000 }] }] }, /parts\[0\]\.parts\[0\]\.color/],
			[{ materials: { metal: external }, material: 'metal', components: { panel: {} },
				parts: [{ use: 'panel', color: 0xff0000 }] }, /parts\[0\]\.color/],
			[{ preset: 'house', materials: [] }, /materials/]
		]) {
			const check = validateModelRecipe(recipe);
			assert.equal(check.ok, false);
			assert.ok(check.errors.some(message => error.test(message)), check.errors.join('; '));
			assert.throws(() => createModel(recipe), { message: 'createModel: ' + check.errors.join('; ') });
		}
		const model = createModel({ material: external, parts: [{ material: null, color: 0xff0000, repeat: { count: 1 } }] });
		try {
			assert.equal(model.children.length, 1);
			assert.equal(model.children[0].material.color.getHex(), 0xff0000);
		} finally { model.dispose(); }
	} finally { external.dispose(); }
});

test('бюджет модели учитывает суммарные узлы, вложенные копии и треугольники до merge', () => {
	const repeat = count => ({ count, step: [1, 0, 0] });
	const plane = { type: 'plane', geometry: { widthSegments: 50, heightSegments: 5 } };
	const nested = count => ({ merge: true, components: { plane },
		parts: [{ repeat: repeat(count), mirror: 'x', parts: [{ use: 'plane', repeat: repeat(5) }] }] });
	assert.equal(validateModelRecipe(nested(100)).ok, true); // 500 × 5 × 2 × 100 = 500000
	const groups = count => Array.from({ length: 5 }, () => ({ repeat: repeat(count), parts: [{}] }));
	assert.equal(validateModelRecipe({ parts: groups(1000) }).ok, true); // 10000 узлов включая группы
	const nestedNode = { repeat: repeat(1024), parts: [{}] };
	const deep = levels => {
		let part = {};
		for (let i = 1; i < levels; i++) part = { parts: [part] };
		return { parts: [part] };
	};
	assert.equal(validateModelRecipe(deep(64)).ok, true);
	for (const [recipe, error] of [
		[nested(101), /бюджет треугольников/],
		[{ parts: groups(1001) }, /бюджет узлов/],
		[{ parts: [{ repeat: repeat(1024), parts: [nestedNode] }] }, /бюджет узлов/],
		[deep(65), /лимит глубины/],
		[{ type: 'tree', geometry: { tiers: 65 } }, /geometry\.tiers/],
		[{ type: 'rock', geometry: { detail: 17 } }, /geometry\.detail/],
		[{ type: 'bush', geometry: { blobs: 65 } }, /geometry\.blobs/],
		[{ type: 'grass', geometry: { blades: 257 } }, /geometry\.blades/],
		[{ type: 'flower', geometry: { petals: 257 } }, /geometry\.petals/]
	]) {
		assert.match(validateModelRecipe(recipe).errors.join('; '), error);
		assert.throws(() => createModel(recipe), error);
	}
});
