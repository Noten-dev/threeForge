import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { runInNewContext } from 'node:vm';
import { BoxGeometry, Color, Matrix4, MeshStandardMaterial, Texture, Vector3 } from 'three';
import { createTerrainSystem, InstancedBatcher } from '../../threeForge.js';

// Run the actual Blob worker protocol, but deliver replies at controlled times.
async function setup(t, { workers = 2, viewDistance = 1, lodRings = [
	{ maxDist: 0, segments: 4 }, { maxDist: 1, segments: 2 }
] } = {}) {
	const pool = [];
	class ControlledWorker {
		constructor(url) {
			this.requests = [];
			const self = { postMessage: data => this.onmessage({ data }) };
			this.ready = resolveObjectURL(url).text().then(code => {
				runInNewContext(code, { self });
				this.respond = request => self.onmessage({ data: request });
				this.respond(this.requests.shift());
			});
			pool.push(this);
		}
		postMessage(request) { this.requests.push(structuredClone(request)); }
		terminate() { this.requests.length = 0; }
	}
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
	Object.defineProperty(globalThis, 'Worker', { configurable: true, value: ControlledWorker });
	t.after(() => {
		if (previous === undefined) delete globalThis.Worker;
		else Object.defineProperty(globalThis, 'Worker', previous);
	});
	const focus = new Vector3();
	const world = createTerrainSystem({ edits: true, water: false, details: false,
		streamer: { workers, focus, chunkSize: 8, viewDistance, lodRings } });
	t.after(() => world.dispose());
	await Promise.all(pool.map(worker => worker.ready));
	return { world, focus, pool, streamer: world.streamer };
}

function reply(pool, cx, seg) {
	const worker = pool.find(w => w.requests.some(r => r.chunkX === cx && r.chunkZ === 0 && r.segments === seg));
	assert.ok(worker, `pending chunk ${cx},0 with ${seg} segments`);
	worker.respond(worker.requests.shift());
}

function failBuild(worker) {
	const request = worker.requests.shift();
	assert.equal(request?.cmd, 'build');
	worker.onmessage({ data: { id: request.id, cmd: 'error', error: 'test build failure' } });
}

function advanceTo(streamer, worker, cx, seg) {
	for (let i = 0; i <= (2 * streamer.viewDistance + 1) ** 2; i++) {
		streamer.update();
		const request = worker.requests[0];
		if (request?.chunkX === cx && request.chunkZ === 0 && request.segments === seg) return;
		if (request === undefined) break;
		worker.respond(worker.requests.shift());
	}
	assert.fail(`chunk ${cx},0 with ${seg} segments was not scheduled`);
}

function vertexHeight(streamer, x, z) {
	const chunk = streamer.getChunkAt(x, z);
	assert.ok(chunk, 'expected a visible chunk');
	const vertices = chunk.mesh.geometry.getAttribute('position');
	const ix = (x - chunk.mesh.position.x) * chunk.seg / streamer.chunkSize;
	const iz = (z - chunk.mesh.position.z) * chunk.seg / streamer.chunkSize;
	return vertices.getY(iz * (chunk.seg + 1) + ix);
}

test('a brush edit survives a delayed LOD reply, later streaming, and reset', async t => {
	const { world, focus, pool, streamer } = await setup(t, { workers: 1 });
	streamer.update();
	reply(pool, 0, 4);
	const before = vertexHeight(streamer, 4, 4);
	focus.x = 8;
	streamer.update();
	reply(pool, 1, 4);
	advanceTo(streamer, pool[0], 0, 2);
	world.editHeight(4, 4, 2, 5);
	assert.equal(vertexHeight(streamer, 4, 4), Math.fround(world.height(4, 4)));
	reply(pool, 0, 2);
	assert.equal(vertexHeight(streamer, 4, 4), Math.fround(world.height(4, 4)));
	advanceTo(streamer, pool[0], 0, 2);
	reply(pool, 0, 2);
	assert.equal(streamer.getChunkAt(4, 4).seg, 2);
	assert.equal(vertexHeight(streamer, 4, 4), Math.fround(world.height(4, 4)));

	focus.x = 80;
	streamer.update();
	reply(pool, 10, 4);
	assert.equal(streamer.getChunkAt(4, 4), undefined);
	focus.x = 0;
	streamer.update();
	reply(pool, 0, 4);
	assert.ok(vertexHeight(streamer, 4, 4) > before + 4.9);
	world.clearEdits();
	assert.equal(vertexHeight(streamer, 4, 4), before);
	focus.x = 8;
	streamer.update();
	reply(pool, 1, 4);
	advanceTo(streamer, pool[0], 0, 2);
	reply(pool, 0, 2);
	assert.equal(vertexHeight(streamer, 4, 4), before);
});

test('an edit before the first mesh is committed is visible on the first accepted build', async t => {
	const { world, pool, streamer } = await setup(t, { workers: 1, viewDistance: 0 });
	streamer.update();
	world.editHeight(4, 4, 2, 5);
	reply(pool, 0, 4);
	assert.equal(streamer.getChunkAt(4, 4), undefined);
	streamer.update();
	reply(pool, 0, 4);
	assert.equal(vertexHeight(streamer, 4, 4), Math.fround(world.height(4, 4)));
});

test('a teleport discards both late meshes and jobs queued around the old focus', async t => {
	const { focus, pool, streamer } = await setup(t, { workers: 1 });
	streamer.update();
	focus.x = 80;
	reply(pool, 0, 4); // no update has observed the teleport yet
	assert.equal(streamer.getChunkAt(0, 0), undefined);
	streamer.update();
	reply(pool, 10, 4);
	for (let i = 0; i < 10; i++) {
		streamer.update();
		if (pool[0].requests.length) pool[0].respond(pool[0].requests.shift());
	}
	assert.equal(streamer.chunks.size, 9);
	for (const chunk of streamer.chunks.values()) assert.ok(Math.abs(chunk.cx - 10) <= 1);
});

test('an older LOD cannot replace a newer mesh for the same chunk', async t => {
	const { focus, pool, streamer } = await setup(t);
	streamer.update(); // builds (0,0) at LOD 4 and (-1,-1) at LOD 2
	pool[1].respond(pool[1].requests.shift());
	focus.x = 8;
	streamer.update();
	reply(pool, 1, 4);
	advanceTo(streamer, pool[1], 0, 2);
	reply(pool, 0, 2);
	const mesh = streamer.getChunkAt(4, 4).mesh;
	reply(pool, 0, 4);
	assert.equal(streamer.getChunkAt(4, 4).mesh, mesh);
});

test('a late mesh with the right LOD but wrong edge stitching is discarded', async t => {
	const { world, focus, pool, streamer } = await setup(t, { workers: 1, viewDistance: 2,
		lodRings: [{ maxDist: 1, segments: 4 }, { maxDist: 2, segments: 2 }] });
	streamer.update();
	focus.x = 8; // (0,0) still needs 4 segments, but its west edge now borders LOD 2.
	reply(pool, 0, 4);
	assert.equal(streamer.getChunkAt(0, 0), undefined);
	advanceTo(streamer, pool[0], 0, 4);
	reply(pool, 0, 4);
	const actual = streamer.getChunkAt(0, 0).mesh.geometry.getAttribute('position').array;
	const expected = world.terrain.buildChunkArrays(0, 0, 8, 4,
		{ skirt: 5, stitch: { north: 4, south: 4, west: 2, east: 4 } });
	assert.deepEqual(Float32Array.from(actual), expected.positions);
});

test('synchronous streaming rebuilds the settled LOD after the focus moves', async t => {
	const { world, focus, streamer } = await setup(t, { workers: 0 });
	streamer.update();
	world.editHeight(4, 4, 2, 5);
	focus.x = 8;
	for (let i = 0; i < 9; i++) streamer.update();
	assert.equal(streamer.getChunkAt(4, 4).seg, 2);
	assert.equal(vertexHeight(streamer, 4, 4), Math.fround(world.height(4, 4)));
});

test('preload builds only requested rings, reuses meshes and keeps the normal update budget', async t => {
	const { focus, streamer, world } = await setup(t, { workers: 0, viewDistance: 2 });
	streamer.budgetMs = 0;
	assert.throws(() => streamer.preload(-1), RangeError);
	assert.throws(() => streamer.preload(1.1), RangeError);
	assert.equal(streamer.preload(0), streamer);
	assert.equal(streamer.stats.chunks, 1);
	assert.equal(streamer.stats.queued, 24);
	streamer.preload();
	assert.equal(streamer.stats.chunks, 9);
	assert.equal(streamer.stats.queued, 16);
	streamer.preload();
	assert.equal(streamer.stats.built, 9);
	streamer.update();
	assert.ok(streamer.stats.queued > 0);
	streamer.preload(100);
	assert.equal(streamer.stats.built, 25);
	assert.equal(streamer.stats.queued, 0);
	const before = vertexHeight(streamer, 4, 4);
	world.editHeight(4, 4, 2, 5);
	for (let i = 0; i < 3; i++) {
		focus.x = -80;
		streamer.preload(0);
		assert.equal(streamer.chunks.size, 1);
		assert.equal(streamer.getChunkAt(-80, 0).seg, 4);
		focus.x = 0;
		streamer.preload();
		assert.equal(streamer.chunks.size, 9);
		assert.ok(vertexHeight(streamer, 4, 4) > before + 4.9);
	}
	world.dispose();
	streamer.preload();
	assert.equal(streamer.chunks.size, 0);
});

test('preload takes over a pending worker job and ignores its late geometry', async t => {
	const { focus, streamer, pool } = await setup(t, { workers: 1 });
	streamer.update();
	streamer.preload(0);
	const previous = streamer.getChunkAt(0, 0).mesh;
	reply(pool, 0, 4);
	assert.equal(streamer.getChunkAt(0, 0).mesh, previous);
	assert.equal(streamer.stats.built, 1);
	focus.x = 8;
	streamer.preload(1);
	assert.equal(streamer.getChunkAt(0, 0).seg, 2);
	assert.equal(streamer.getChunkAt(8, 0).seg, 4);
	assert.equal(streamer.stats.queued, 0);
	focus.x = 16;
	streamer.update();
	reply(pool, 2, 4);
	assert.equal(streamer.getChunkAt(16, 0).seg, 4);
});

test('a failed chunk retries without moving the camera and returns to worker streaming', async t => {
	const { streamer, pool, focus } = await setup(t, { workers: 1, viewDistance: 0 });
	streamer.update();
	failBuild(pool[0]);
	streamer.update();
	reply(pool, 0, 4);
	assert.ok(streamer.getChunkAt(0, 0));
	focus.x = 8;
	streamer.update();
	reply(pool, 1, 4);
	assert.ok(streamer.getChunkAt(8, 0));
});

test('repeated build errors fall back to one synchronous build without disabling the pool', async t => {
	const { streamer, pool, world, focus } = await setup(t, { workers: 1, viewDistance: 0 });
	for (let i = 0; i < 2; i++) {
		streamer.update();
		failBuild(pool[0]);
	}
	for (let i = 0; i < 5; i++) streamer.update();
	assert.equal(vertexHeight(streamer, 4, 4), Math.fround(world.height(4, 4)));
	assert.equal(streamer.stats.built, 1);
	assert.equal(streamer.stats.inFlight + streamer.stats.queued, 0);
	focus.x = 8;
	streamer.update();
	reply(pool, 1, 4);
});

test('a brush edit supersedes an in-flight retry', async t => {
	const { streamer, pool, world } = await setup(t, { workers: 1, viewDistance: 0 });
	streamer.update();
	failBuild(pool[0]);
	streamer.update();
	world.editHeight(4, 4, 2, 5);
	reply(pool, 0, 4);
	assert.equal(streamer.getChunkAt(0, 0), undefined);
	streamer.update();
	reply(pool, 0, 4);
	assert.equal(vertexHeight(streamer, 4, 4), Math.fround(world.height(4, 4)));
});

test('teleport discards a pending fallback and a late error from a retry', async t => {
	const { streamer, pool, focus } = await setup(t, { workers: 1, viewDistance: 0 });
	streamer.update();
	failBuild(pool[0]);
	streamer.update();
	failBuild(pool[0]);
	focus.x = 80;
	streamer.update();
	failBuild(pool[0]);
	streamer.update();
	focus.x = 160;
	failBuild(pool[0]);
	streamer.update();
	reply(pool, 20, 4);
	assert.equal(streamer.chunks.size, 1);
	assert.ok(streamer.getChunkAt(160, 0));
});

function detailWorld(t, { types, ...options } = {}, x = 0) {
	const focus = new Vector3(x, 0, 0);
	const world = createTerrainSystem({
		material: false, water: false, yOffset: 3,
		streamer: { focus, workers: 0, chunkSize: 8, viewDistance: 1, budgetMs: Infinity,
			lodRings: [{ maxDist: 0, segments: 4 }, { maxDist: 1, segments: 2 }] },
		details: {
			budgetMs: Infinity,
			types: { tree: { budget: 7 }, grass: { maxRing: 0 }, flower: { enabled: false },
				bush: { enabled: false }, rock: { enabled: false }, ...types },
			scatter: (cx, cz, size) => ['tree', 'grass'].map(type => ({
				type, position: { x: (cx + 0.5) * size, y: 1, z: (cz + 0.5) * size }, scale: 1, rotationY: 0.7
			})),
			...options
		}
	});
	t.after(() => world.dispose());
	return world;
}

function detailMeshes(world, type) {
	const { geometry } = world.details.batchers[type];
	return world.group.children.filter(mesh => mesh.isInstancedMesh && mesh.geometry === geometry && mesh.count > 0);
}

function detailInstances(world, type) {
	const matrix = new Matrix4(), color = new Color(), result = [];
	for (const mesh of detailMeshes(world, type)) {
		assert.ok(mesh.visible, 'a page with live instances must render');
		for (let i = 0; i < mesh.count; i++) {
			mesh.getMatrixAt(i, matrix);
			mesh.getColorAt(i, color);
			result.push([...matrix.elements, ...color.toArray()]);
		}
	}
	return result.sort((a, b) => a[12] - b[12] || a[14] - b[14]);
}

test('spatial pages preserve vegetation across a chunk boundary and teleport return', t => {
	const start = -0.25;
	const baseline = detailWorld(t, {}, start);
	const spatial = detailWorld(t, { pageGrouping: 'spatial' }, start);
	function move(x) {
		for (const world of [baseline, spatial]) {
			world.focus.x = x;
			world.update(0);
		}
		const trees = detailInstances(spatial, 'tree'), grass = detailInstances(spatial, 'grass');
		assert.deepEqual(trees, detailInstances(baseline, 'tree'));
		assert.deepEqual(grass, detailInstances(baseline, 'grass'));
		assert.equal(trees.length, 7, 'tree budget is shared by all pages');
		assert.deepEqual(grass.map(item => item[12]), [(Math.floor(x / 8) + 0.5) * 8]);
		return trees;
	}
	const first = move(start);
	assert.equal(detailMeshes(baseline, 'tree').length, 1);
	const pages = detailMeshes(spatial, 'tree');
	assert.ok(pages.length > 1, 'nearby and distant instances can be culled separately');
	const matrix = new Matrix4();
	for (const page of pages) {
		const groups = new Set();
		for (let i = 0; i < page.count; i++) {
			page.getMatrixAt(i, matrix);
			groups.add(`${Math.floor(matrix.elements[12] / 16)},${Math.floor(matrix.elements[14] / 16)}`);
		}
		assert.equal(groups.size, 1, 'a page does not cross a spatial cell boundary, including negative chunks');
	}
	move(0.25);
	assert.ok(move(320).every(item => item[12] > 300), 'no live instance from the old region');
	assert.deepEqual(move(start), first);
});

test('removal rebuild shrinks global bounds without losing offset or wind-displaced geometry', t => {
	const geometry = new BoxGeometry(2, 2, 2).translate(6, 3, -4);
	geometry.computeBoundingSphere();
	t.after(() => geometry.dispose());
	const options = { geometries: { tree: geometry }, types: { tree: { maxRing: 8 } },
		sway: { tree: { strength: -5, maskHeight: 1 } } };
	const baseline = detailWorld(t, options);
	const rebuilt = detailWorld(t, { ...options, rebuildPageBounds: true });
	for (const world of [baseline, rebuilt]) {
		world.details.populateChunk(5, 0).populateChunk(0, 0).update(0);
		const [page, ...rest] = detailMeshes(world, 'tree');
		assert.equal(rest.length, 0, 'bounds rebuild alone retains global grouping');
		const before = page.boundingSphere.radius;
		world.details.removeChunk(5, 0).update(0);
		assert.equal(page.count, 1);
		if (world === baseline) assert.equal(page.boundingSphere.radius, before);
		else {
			assert.ok(page.boundingSphere.radius < before / 2, 'the departed extremum no longer inflates the page');
			const matrix = new Matrix4(), point = new Vector3();
			page.getMatrixAt(0, matrix);
			const vertices = geometry.getAttribute('position');
			for (let i = 0; i < vertices.count; i++) {
				for (const sign of [-1, 1]) {
					point.fromBufferAttribute(vertices, i);
					point.x += sign * 5;
					point.z += sign * 2.75;
					assert.ok(page.boundingSphere.containsPoint(point.applyMatrix4(matrix)));
				}
			}
		}
	}
});

for (const [label, parameters] of [
	['transparent', { transparent: true }],
	['no depth write', { depthWrite: false }],
	['no depth test', { depthTest: false }],
	['displaced', { displacementScale: 12, displacementBias: -2 }]
]) {
	test(`${label} detail materials retain global grow-only bounds`, t => {
		const material = new MeshStandardMaterial(parameters);
		t.after(() => material.dispose());
		if (label === 'displaced') {
			material.displacementMap = new Texture();
			t.after(() => material.displacementMap.dispose());
		}
		const world = detailWorld(t, { materials: { tree: material }, pageGrouping: 'spatial', rebuildPageBounds: true });
		world.details.populateChunk(0, 0).populateChunk(-4, 0).update(0);
		const [page, ...rest] = detailMeshes(world, 'tree');
		assert.equal(rest.length, 0);
		const before = page.boundingSphere.clone();
		world.details.removeChunk(0, 0).update(0);
		assert.ok(page.boundingSphere.equals(before));
	});
}

test('a page retains pending instance uploads if culled between updates', t => {
	const geometry = new BoxGeometry(), material = new MeshStandardMaterial();
	const batcher = new InstancedBatcher({ geometry, material, pageSize: 3, useColor: true });
	t.after(() => { batcher.dispose(); geometry.dispose(); material.dispose(); });
	const matrix = new Matrix4();
	const handles = [batcher.add(matrix), batcher.add(matrix), batcher.add(matrix)];
	batcher.flush();
	const { mesh } = batcher.pages[0];
	const attributes = [mesh.instanceMatrix, mesh.instanceColor];
	const uploaded = attributes.map(attr => { attr.clearUpdateRanges(); return attr.array.slice(); });
	batcher.setMatrix(handles[0], matrix.makeTranslation(3, 0, 0)).setColor(handles[0], 0xff0000).flush();
	batcher.setMatrix(handles[2], matrix.makeTranslation(7, 0, 0)).setColor(handles[2], 0x00ff00).flush();
	// Apply the same partial transfers as WebGLAttributes on the next visible draw.
	for (let i = 0; i < attributes.length; i++) {
		const { array, updateRanges } = attributes[i];
		if (updateRanges.length === 0) uploaded[i].set(array);
		else for (const { start, count } of updateRanges) {
			uploaded[i].set(array.subarray(start, start + count), start);
		}
		assert.deepEqual(uploaded[i], array);
	}
});
