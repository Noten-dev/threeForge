import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { runInNewContext } from 'node:vm';
import { Vector3 } from 'three';
import { createTerrainSystem } from '../../threeForge.js';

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
