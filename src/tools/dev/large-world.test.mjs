import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import * as TF from '../../threeForge.js';

function close(value, expected, tolerance = 1e-8) {
	assert.ok(Math.abs(value - expected) < tolerance, `${value} != ${expected}`);
}

test('spatial hash falls back to conservative candidates outside safe cell indices', () => {
	const grid = new TF.SpatialHashGrid(1);
	const origin = { id: 1, getBounds(box) { box.min.setScalar(0); box.max.setScalar(0); } };
	grid.insert(origin);
	// Fail instead of hanging the entire test suite on a non-advancing i++.
	grid._key = () => assert.fail('an unsafe index reached the bucket loop');
	for (const axis of ['x', 'y', 'z']) {
		const p = new THREE.Vector3();
		p[axis] = 2 ** 53;
		const body = { id: axis, getBounds(box) { box.set(p, p); } };
		grid.insert(body);
		const results = grid.queryBox(new THREE.Box3(p, p), []);
		assert.ok(results.includes(body) && results.includes(origin));
	}
	grid.clear();
	assert.equal(grid.queryBox(new THREE.Box3(new THREE.Vector3(), new THREE.Vector3()), []).length, 0);
});

test('Float32 BVH bounds preserve narrow frusta even when node center rounding exceeds radius', () => {
	const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
	camera.position.set(1e9 + 20, -1e9 + 20, 1);
	camera.updateMatrixWorld();
	const frustum = new THREE.Frustum().setFromProjectionMatrix(camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse));
	const items = [-10, -5, 0, 5, 10].map(dx => ({
		sphere: new THREE.Sphere(new THREE.Vector3(camera.position.x + dx, camera.position.y, 0), 0.1),
		ref: dx
	}));
	const bvh = new TF.CullBVH().build(items);
	assert.deepEqual(bvh.query(frustum, []), [0]);
	bvh.clear();
	assert.deepEqual(bvh.query(frustum, []), []);
});

for (const camera of [new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 100),
	new THREE.PerspectiveCamera(90, 1, 0.1, 100)]) {
	test(`screen LOD honors zoom for ${camera.type} and preserves distance mode`, () => {
		camera.position.z = 10;
		const lod = new TF.LODGroup({ camera, metric: 'screen', radius: 1, dither: false, hysteresis: 0 });
		const high = new THREE.Group(), low = new THREE.Group();
		lod.addLevel(high, 1).addLevel(low, 0.15);
		lod.update();
		assert.ok(low.visible && !high.visible);
		camera.zoom = 2;
		camera.updateProjectionMatrix();
		lod.update();
		assert.ok(high.visible && !low.visible);
		camera.position.z = 30;
		lod.update();
		assert.equal(high.visible, !!camera.isOrthographicCamera);
		lod.dispose();
		const byDistance = new TF.LODGroup({ camera, dither: false });
		byDistance.addLevel(high).addLevel(low, 20).update();
		assert.ok(low.visible);
		byDistance.dispose();
	});
}

test('floating origin uses a stable cell, round-trips picks and exposes only actual shifts', () => {
	const origin = new TF.FloatingOrigin({ cellSize: 64 });
	const point = new THREE.Vector3(1e12 + 0.125, -1e12 + 1, 0.5);
	assert.ok(origin.update(point));
	assert.ok(origin.offset.equals(origin.delta));
	const local = origin.toLocal(point);
	assert.deepEqual(local.toArray(), [0.125, 1, 0.5]);
	assert.ok(origin.toWorld(local).equals(point));
	assert.equal(origin.update(point.clone().addScalar(35)), false);
	assert.equal(origin.delta.length(), 0);
	assert.ok(origin.update(point.clone().addScalar(-70)));
	assert.ok(origin.toLocal(point).equals(local.sub(origin.delta)));
	assert.throws(() => new TF.FloatingOrigin({ cellSize: 0 }), RangeError);
});

test('planar camera preserves CSS picking and center scale across projection, aspect and zoom changes', () => {
	const rig = new TF.PlanarCamera({ width: 800, height: 600, azimuth: 0.3, elevation: 1.1 });
	const point = new THREE.Vector3(2, 1, -3);
	for (const [width, height] of [[800, 600], [400, 900]]) {
		for (const distance of [25, 100, 800]) {
			rig.resize(width, height).moveTo(point, distance, true);
			let previous;
			for (const camera of [new THREE.PerspectiveCamera(), new THREE.OrthographicCamera()]) {
				rig.setCamera(camera);
				const screenCenter = rig.project(point);
				close(screenCenter.x, width / 2);
				close(screenCenter.y, height / 2);
				const offset = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).add(point);
				const screenRight = rig.project(offset);
				if (previous) close(previous, screenRight.x);
				previous = screenRight.x;
				const sample = new THREE.Vector3(2.5, 0, -4.25);
				const screen = rig.project(sample);
				const hit = rig.unproject(screen.x, screen.y);
				close(hit.distanceTo(sample), 0);
			}
		}
	}
	rig.elevation = Math.PI / 2;
	rig.update(0.1);
	close(rig.unproject(200, 450, point.y).distanceTo(point), 0);
	assert.equal(rig.unproject(200, 450, 2000), null);
	assert.throws(() => rig.resize(600, 0), RangeError);
	assert.throws(() => rig.zoomBy(-1), RangeError);
});

test('planar camera follows nested subjects and moves independently of render cadence', () => {
	const subject = new THREE.Group(), group = new THREE.Group();
	group.position.set(1, 2, 3);
	subject.position.set(4, 5, 6);
	group.add(subject);
	const rigs = [30, 144].map(fps => {
		const rig = new TF.PlanarCamera({ damping: 3 });
		rig.follow(subject).zoomBy(0.001);
		for (let i = 0; i < fps; i++) rig.update(1 / fps);
		return rig;
	});
	close(rigs[0].target.distanceTo(rigs[1].target), 0);
	close(rigs[0].distance, rigs[1].distance);
	const rig = rigs[0];
	assert.deepEqual(rig.goal.toArray(), [5, 7, 9]);
	assert.equal(rig.goalDistance, rig.minDistance);
	rig.pan(2, 1).zoomBy(10000);
	subject.position.setScalar(30);
	rig.update(1);
	assert.deepEqual(rig.goal.toArray(), [7, 7, 10]);
	assert.equal(rig.goalDistance, rig.maxDistance);
	rig.damping = 0;
	rig.follow(subject.position).update(0);
	assert.ok(rig.target.equals(subject.position));
});

test('planar picking filters hidden branches, disabled layers and clipped objects', t => {
	const camera = new THREE.PerspectiveCamera(45, 1, 2, 20);
	const rig = new TF.PlanarCamera({ camera, width: 100, height: 100, distance: 10, elevation: Math.PI / 2 });
	const group = new THREE.Group();
	const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
	t.after(() => { mesh.geometry.dispose(); mesh.material.dispose(); });
	const hidden = new THREE.Group();
	const disabled = mesh.clone(), clipped = mesh.clone();
	disabled.layers.set(2);
	disabled.position.y = 2;
	clipped.position.y = 9;
	hidden.add(mesh.clone());
	hidden.position.y = 5;
	hidden.visible = false;
	group.add(mesh, hidden, disabled, clipped);
	assert.equal(rig.pick(50, 50, [group]).object, mesh);
	mesh.material.visible = false;
	assert.equal(rig.pick(50, 50, [group]), null);
	mesh.material.visible = true;
	hidden.visible = true;
	assert.equal(rig.pick(50, 50, [group]).object, hidden.children[0]);
	assert.equal(rig.pick(-5, 50, [group]), null);
});

test('InstancedLOD переносит цвет и выбор между страницами, меняет LOD и начало координат', t => {
	const scene = new THREE.Scene();
	const camera = new THREE.OrthographicCamera(-5,5,5,-5,.1,100);
	camera.position.z = 10;
	const geometry = new THREE.SphereGeometry(.5);
	const material = new THREE.MeshBasicMaterial();
	const pool = new TF.InstancedLOD({ parent: scene, pageSize: 2, useColor: true,
		levels: [{ geometry, material, minPixels: 15 }, { geometry, material }] });
	t.after(() => { pool.dispose(); geometry.dispose(); material.dispose(); });
	const offset = new THREE.Vector3(1e11,0,0);
	const m = new THREE.Matrix4();
	const a = pool.add(m.makeTranslation(offset.x+1,0,0));
	const b = pool.add(m.makeTranslation(offset.x,0,0));
	const c = pool.add(m.makeTranslation(offset.x+10,0,0));
	assert.equal(pool.update(camera,100,offset),2);
	assert.equal(pool.levels[1].batch.count,2);
	pool.remove(a);
	pool.setColor(b,0x33ffee);
	const ray = new THREE.Raycaster(camera.position,new THREE.Vector3(0,0,-1));
	assert.equal(pool.getHandle(ray.intersectObjects(scene.children)[0]),b);
	camera.zoom = 2;
	camera.updateProjectionMatrix();
	assert.equal(pool.update(camera,100,offset),1);
	assert.equal(pool.levels[0].batch.count,1);
	const color = new THREE.Color();
	pool.levels[0].batch.pages[0].mesh.getColorAt(0,color);
	assert.equal(color.getHex(),0x33ffee);
	pool.setMatrix(c,m.makeTranslation(offset.x+.75,0,0));
	assert.equal(pool.update(camera,100,offset),2);
	offset.x += 1;
	pool.update(camera,100,offset);
	pool.levels[0].batch.pages[0].mesh.getMatrixAt(0,m);
	close(m.elements[12],-1);
	scene.position.x = 100;
	assert.equal(pool.update(camera,100,offset),0);
	pool.culling = false;
	assert.equal(pool.update(camera,100,offset),2);
	pool.dispose();
	assert.equal(scene.children.length,0);
});

test('RegionStreamer перепланирует очередь после телепорта и выгружает ровно один раз', () => {
	const active = new Set();
	let calls = 0;
	const streamer = new TF.RegionStreamer({size: 16, radius: 1, budget: 2,
		load(x,z) {
			const key = x + ',' + z;
			assert.ok(!active.has(key));
			active.add(key);
			calls++;
			return key;
		},
		unload(key) { assert.ok(active.delete(key)); calls++; }
	});
	assert.equal(streamer.update({x:-1,z:-1}),7);
	assert.ok(active.has('-1,-1'));
	for (let i=0; i<500; i++) {
		const before = calls;
		streamer.update({x:i*400,z:i});
		assert.ok(calls-before<=2 && active.size<=9);
	}
	while (streamer.update({x:0,z:0})) { /* дождаться оставшихся операций */ }
	assert.equal(streamer.count,9);
	assert.ok(active.has('0,0'));
	streamer.dispose();
	streamer.dispose();
	assert.equal(active.size,0);
	assert.equal(streamer.pending,0);
});

test('Неподвижная группа не загружает матрицы повторно и реагирует на изменение масштаба и состава', () => {
	const geometry = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial();
	const camera = new THREE.PerspectiveCamera(60,1,.1,100);
	camera.position.z = 10;
	const pool = new TF.InstancedLOD({levels:[{geometry,material,minPixels:20},{geometry,material}]});
	const m = new THREE.Matrix4();
	const a = pool.add(m);
	assert.equal(pool.update(camera,100),1);
	const batch = pool.levels[1].batch;
	const attr = batch.pages[0].mesh.instanceMatrix, version = attr.version;
	for (let i=0;i<100;i++) pool.setMatrix(a,m).update(camera,100);
	assert.equal(attr.version,version);
	pool.update(camera,300);
	assert.equal(batch.count,0);
	pool.remove(a);
	assert.equal(pool.update(camera,300),0);
	assert.ok(!pool.levels[0].batch.pages[0].mesh.visible);
	pool.add(m);
	assert.equal(pool.update(camera,300),1);
	camera.position.x = 100;
	assert.equal(pool.update(camera,300),0);
	pool.dispose(); geometry.dispose(); material.dispose();
});

test('Смена областей на 10^12 сохраняет совпадение HUD, инстанса и луча выбора', () => {
	const scene = new THREE.Scene(), geometry = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial();
	const origin = new TF.FloatingOrigin({cellSize: 64});
	const rig = new TF.PlanarCamera({width:800,height:450,distance:36,elevation:1});
	const group = new TF.InstancedLOD({parent:scene,pageSize:8,levels:[{geometry,material}]});
	const regions = new TF.RegionStreamer({size:64,radius:1,budget:3,
		load(x,z) {
			const handle = group.add(new THREE.Matrix4().makeTranslation(x*64+.125,0,z*64+.25));
			handle.region = [x,z];
			return handle;
		},
		unload(handle) { group.remove(handle); }
	});
	const point = new THREE.Vector3();
	for (let i=0;i<120;i++) {
		point.set(1e12+i*64+.125, 0, -1e12+.25);
		origin.update(point);
		rig.moveTo(origin.toLocal(point),36,true);
		while (regions.update(point)) { /* ограничено тремя регионами за шаг */ }
		assert.equal(group.count,9);
		assert.equal(group.update(rig.camera,450,origin.offset),1);
		const handle = group.getHandle(rig.pick(400,225,[scene]));
		assert.deepEqual(handle.region,[Math.floor(point.x/64),Math.floor(point.z/64)]);
		assert.ok(origin.toWorld(rig.unproject(400,225)).equals(point));
	}
	regions.dispose();
	assert.equal(group.count,0);
	group.dispose(); geometry.dispose(); material.dispose();
	assert.equal(scene.children.length,0);
});
