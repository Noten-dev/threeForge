import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { cpus } from 'node:os';
import { MeshoptEncoder } from 'meshoptimizer/encoder';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';

// glTF с внешними буфером/текстурой и тот же ассет в формате GLB.
function fixture() {
	const json = {
		asset: { version: '2.0' }, scene: 1,
		scenes: [{ name: 'alternate', nodes: [0] }, { name: 'default', nodes: [0, 3] }],
		nodes: [{ name: 'Rig', children: [1, 2] }, { name: 'Surface', mesh: 0, skin: 0 }, {}, { name: 'Marker' }],
		skins: [{ joints: [2] }], meshes: [], animations: [], buffers: [], bufferViews: [], accessors: [],
		materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, extensions: { KHR_materials_unlit: {} } }],
		extensionsUsed: ['KHR_materials_unlit'], textures: [{ source: 0 }]
	};
	const parts = [];
	let offset = 0;
	function accessor(data, type, count, componentType = 5126, bounds = {}) {
		const buffer = Buffer.from(data.buffer);
		const bufferView = json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: buffer.length }) - 1;
		parts.push(buffer);
		offset += buffer.length;
		return json.accessors.push({ bufferView, componentType, count, type, ...bounds }) - 1;
	}
	const f = values => new Float32Array(values);
	const position = accessor(f([-0.45, -0.5, 0, 0.45, -0.5, 0, 0, 0.35, 0]), 'VEC3', 3, 5126, {
		min: [-0.45, -0.5, 0], max: [0.45, 0.35, 0]
	});
	const uv = accessor(f([0, 0, 1, 0, 0.5, 1]), 'VEC2', 3);
	const joints = accessor(new Uint8Array(12), 'VEC4', 3, 5121);
	const weights = accessor(f([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), 'VEC4', 3);
	const morph = accessor(f([0, 0, 0, 0, 0, 0, 0, 0.5, 0]), 'VEC3', 3, 5126, { min: [0, 0, 0], max: [0, 0.5, 0] });
	json.meshes.push({ weights: [0], primitives: [{
		attributes: { POSITION: position, TEXCOORD_0: uv, JOINTS_0: joints, WEIGHTS_0: weights },
		material: 0, targets: [{ POSITION: morph }]
	}] });
	const time = accessor(f([0, 1]), 'SCALAR', 2, 5126, { min: [0], max: [1] });
	const translation = accessor(f([0, 0, 0, 0.75, 0, 0]), 'VEC3', 2);
	const influence = accessor(f([0, 1]), 'SCALAR', 2);
	json.animations.push({ name: 'move', samplers: [
		{ input: time, output: translation }, { input: time, output: influence }
	], channels: [
		{ sampler: 0, target: { node: 2, path: 'translation' } },
		{ sampler: 1, target: { node: 1, path: 'weights' } },
		{ sampler: 0, target: { node: 3, path: 'translation' } }
	] });
	const reverse = accessor(f([0, 0, 0, -0.75, 0, 0]), 'VEC3', 2);
	json.animations.push({ name: 'reverse', samplers: [
		{ input: time, output: reverse }, { input: time, output: influence }
	], channels: json.animations[0].channels.slice(0, 2) });
	const bin = Buffer.concat(parts);
	return { json, bin };
}

function makeGLB(json, parts) {
	const align = size => Math.ceil(size / 4) * 4;
	const text = Buffer.from(JSON.stringify(json));
	const binLength = align(parts.reduce((size, part) => size + part.length, 0)), jsonLength = align(text.length);
	const out = Buffer.alloc(28 + jsonLength + binLength);
	out.write('glTF');
	out.writeUInt32LE(2, 4);
	out.writeUInt32LE(out.length, 8);
	out.writeUInt32LE(jsonLength, 12);
	out.write('JSON', 16);
	out.fill(0x20, 20, 20 + jsonLength);
	text.copy(out, 20);
	out.writeUInt32LE(binLength, 20 + jsonLength);
	out.write('BIN\0', 24 + jsonLength);
	let offset = 28 + jsonLength;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

// northern-pine@1: три потока вершин без индексов. Не меняем ни порядок, ни точность.
async function compressPine(glb) {
	await MeshoptEncoder.ready;
	const extension = 'EXT_meshopt_compression';
	const jsonLength = glb.readUInt32LE(12);
	const json = JSON.parse(glb.toString('utf8', 20, 20 + jsonLength));
	const bin = glb.subarray(28 + jsonLength);
	let offset = 0;
	const parts = json.bufferViews.map(view => {
		const { byteOffset, byteLength, byteStride } = view;
		const count = byteLength / byteStride;
		const packed = MeshoptEncoder.encodeGltfBuffer(bin.subarray(byteOffset, byteOffset + byteLength), count, byteStride, 'ATTRIBUTES');
		view.extensions = { [extension]: { buffer: 0, byteOffset: offset, byteLength: packed.length, byteStride, count, mode: 'ATTRIBUTES' } };
		view.buffer = 1; // Исходная раскладка без данных: декодер обязателен.
		offset += packed.length;
		return packed;
	});
	json.buffers.unshift({ byteLength: offset });
	json.extensionsRequired = json.extensionsUsed = [extension];
	return makeGLB(json, parts);
}

// Вызывается в новом документе для каждого замера. Оба варианта начинают без GLTFLoader.
async function measurePine({ url, compressed }) {
	const THREE = await import('three');
	const { createGLTFCache } = await import('/src/threeForge.js');
	let decoderMs = 0;
	const cache = compressed ? createGLTFCache({
		async configureLoader(loader) {
			const start = performance.now();
			const { MeshoptDecoder } = await import('three/addons/libs/meshopt_decoder.module.js');
			await MeshoptDecoder.ready;
			loader.setMeshoptDecoder(MeshoptDecoder);
			decoderMs = performance.now() - start;
		}
	}) : createGLTFCache();
	const renderer = new THREE.WebGLRenderer();
	const target = new THREE.WebGLRenderTarget(128, 128);
	renderer.setRenderTarget(target);
	const pixels = new Uint8Array(128 * 128 * 4);
	const scene = new THREE.Scene();
	scene.add(new THREE.AmbientLight(0xffffff, Math.PI));
	const camera = new THREE.OrthographicCamera(-6.5, 6.5, 6.5, -6.5, 0.1, 50);
	camera.position.set(0, 5.8, 20);
	const cycles = [];
	for (let i = 0; i < 2; i++) {
		const start = performance.now();
		const asset = await cache.load(url);
		const tree = asset.instantiate();
		scene.add(tree.scene);
		renderer.render(scene, camera);
		await renderer.readRenderTargetPixelsAsync(target, 0, 0, 128, 128, pixels);
		const ms = performance.now() - start;
		if (!pixels.some((v, k) => k % 4 === 1 && v > 0) || renderer.getContext().getError()) throw new Error(`Empty or invalid frame: ${url}`);

		const { geometry, material } = tree.scene.getObjectByProperty('isMesh', true);
		const arrays = ['position', 'color', 'normal'].map(name => geometry.getAttribute(name).array);
		const hashes = await Promise.all([...arrays, pixels].map(async data =>
			Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)))));
		cycles.push({ ms, hashes, triangles: renderer.info.render.triangles });

		let geometries = 0, materials = 0;
		geometry.addEventListener('dispose', () => geometries++);
		material.addEventListener('dispose', () => materials++);
		asset.dispose();
		const retained = await cache.load(url);
		const copy = retained.instantiate();
		retained.dispose();
		tree.dispose();
		const mesh = copy.scene.getObjectByProperty('isMesh', true);
		if (mesh.geometry !== geometry || mesh.material !== material || geometries || materials) {
			throw new Error(`Resources not shared until last release: ${url}`);
		}
		copy.dispose(); copy.dispose();
		if (geometries !== 1 || materials !== 1 || renderer.info.memory.geometries || tree.scene.parent) {
			throw new Error(`Incomplete or duplicate cleanup: ${url}`);
		}
	}
	target.dispose(); renderer.dispose();
	return { decoderMs, cycles };
}

function timings(samples) {
	const ms = samples.map(t => Number(t.toFixed(2)));
	return { median: ms.toSorted((a, b) => a - b)[Math.floor(ms.length / 2)], samples: ms };
}

const server = createDevServer();
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
let browser;
try {
	browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox'] });
	const page = await browser.newPage();
	const errors = [];
	page.on('pageerror', e => errors.push(e.message));
	page.on('console', message => { if (message.type() === 'warning' || message.type() === 'error') errors.push(message.text()); });
	let decoderRequests = 0;
	page.on('request', request => { if (request.url().includes('meshopt_decoder')) decoderRequests++; });
	const pine = readFileSync(new URL('../../../catalog/models/northern-pine@1/pine.glb', import.meta.url));
	const packed = await compressPine(pine);
	assert.ok(packed.length < pine.length, `Meshopt GLB ${packed.length} >= original ${pine.length}`);
	const plainURL = '/gltf-fixture/pine.glb', packedURL = '/gltf-fixture/pine-meshopt.glb';
	const { json, bin } = fixture();
	const requests = new Map();
	let recover = false;
	let png, glb;
	await page.route('**/gltf-fixture/**', route => {
		const { pathname, search } = new URL(route.request().url());
		requests.set(pathname + search, (requests.get(pathname + search) ?? 0) + 1);
		if (pathname === plainURL || pathname === packedURL) {
			return route.fulfill({ body: pathname === plainURL ? pine : packed, contentType: 'model/gltf-binary' });
		}
		if (pathname.endsWith('/model.gltf')) return route.fulfill({ json: {
			...json, buffers: [{ uri: 'mesh.bin', byteLength: bin.length }], images: [{ uri: 'albedo.png' }]
		} });
		if (pathname.endsWith('/mesh.bin')) return route.fulfill({ body: bin, contentType: 'application/octet-stream' });
		if (pathname.endsWith('/albedo.png')) return route.fulfill({ body: png, contentType: 'image/png' });
		if (pathname.endsWith('/retry.glb') && !recover) {
			recover = true;
			return route.fulfill({ body: 'not glTF', contentType: 'application/octet-stream' });
		}
		if (pathname.endsWith('.glb')) return route.fulfill({ body: glb, contentType: 'model/gltf-binary' });
		return route.fulfill({ status: 404 });
	});
	await page.route('**/gltf-test.html', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
		<link rel="icon" href="data:,"><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/addons/":"/node_modules/three/examples/jsm/"}}</script>` }));
	await page.goto(`http://127.0.0.1:${server.address().port}/gltf-test.html`);
	const pngURL = await page.evaluate(() => {
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = 2;
		const ctx = canvas.getContext('2d');
		ctx.fillStyle = '#d42a0e';
		ctx.fillRect(0, 0, 2, 2);
		return canvas.toDataURL();
	});
	png = Buffer.from(pngURL.split(',')[1], 'base64');
	glb = makeGLB({ ...json,
		buffers: [{ byteLength: bin.length + png.length }],
		bufferViews: [...json.bufferViews, { buffer: 0, byteOffset: bin.length, byteLength: png.length }],
		images: [{ bufferView: json.bufferViews.length, mimeType: 'image/png' }]
	}, [bin, png]);
	const result = await page.evaluate(async () => {
		const THREE = await import('three');
		const { createAnimationBudget, createGLTFCache, installSunShadowPatch, SunLight } = await import('/src/threeForge.js');
		const cache = createGLTFCache({ baseURL: new URL('/gltf-fixture/', location.href) });
		const [a, b] = await Promise.all([cache.load('./model.gltf#first'), cache.load('/gltf-fixture/model.gltf#second')]);
		let invalidIndex;
		try { a.instantiate(2); } catch (e) { invalidIndex = e.name; }
		const left = a.instantiate(0), right = b.instantiate();
		const leftMesh = left.scene.getObjectByName('Surface'), rightMesh = right.scene.getObjectByName('Surface');
		const shared = ['geometry', 'material'].map(field => leftMesh[field] === rightMesh[field]);
		const stats = { geometry: 0, material: 0, texture: 0, boneTexture: 0 };
		const bitmap = leftMesh.material.map.image;
		leftMesh.geometry.addEventListener('dispose', () => stats.geometry++);
		leftMesh.material.addEventListener('dispose', () => stats.material++);
		leftMesh.material.map.addEventListener('dispose', () => stats.texture++);
		const world = new THREE.Scene();
		left.scene.position.x = -1;
		right.scene.position.x = 1;
		world.add(left.scene, right.scene);
		const camera = new THREE.OrthographicCamera(-2, 2, 1, -1, 0.1, 10);
		camera.position.z = 4;
		const renderer = new THREE.WebGLRenderer();
		const target = new THREE.WebGLRenderTarget(128, 64);
		renderer.setRenderTarget(target);
		const pixels = new Uint8Array(128 * 64 * 4);
		async function render() {
			renderer.render(world, camera);
			await renderer.readRenderTargetPixelsAsync(target, 0, 0, 128, 64, pixels);
			const halves = [0, 0], sums = [0, 0];
			for (let i = 0; i < pixels.length; i += 4) {
				if (pixels[i] < 100 || pixels[i + 1] > 80) continue;
				const x = (i / 4) % 128, k = Number(x >= 64);
				halves[k]++;
				sums[k] += x;
			}
			return { halves, sums };
		}
		const before = await render();
		leftMesh.skeleton.boneTexture.addEventListener('dispose', () => stats.boneTexture++);
		const errorsFromAPI = [];
		function reject(fn) {
			try { fn(); errorsFromAPI.push(null); } catch (e) { errorsFromAPI.push(e.name); }
		}
		const states = { move: { clip: 'move' }, back: { clip: 1 }, once: { clip: 'move', loop: 'once', speed: 2 } };
		reject(() => left.createAnimator({ missing: { clip: 'missing' } }));
		const animator = left.createAnimator(states);
		reject(() => left.createAnimator(states));
		reject(() => animator.play('missing'));
		const pose = () => [leftMesh.skeleton.bones[0].position.x, leftMesh.morphTargetInfluences[0]];
		const budget = createAnimationBudget({ maxUpdatesPerFrame: 1 });
		const firstRegistration = budget.add(animator, { minInterval: 0.5 });
		animator.play('move');
		const deferredUpdates = budget.update(0.25);
		const deferred = await render();
		const sampledUpdates = budget.update(0.25);
		firstRegistration.remove();
		const independent = [rightMesh.skeleton.bones[0].position.x, rightMesh.morphTargetInfluences[0]];
		const animated = pose();
		const after = await render();
		const scenes = [left.scene.name, right.scene.name, left.animations[0].tracks.length, right.animations[0].tracks.length];
		animator.play('back', { fade: 0.25 });
		const blendStart = pose();
		animator.update(0.125);
		const blended = pose();
		animator.play('move', { fade: 0.25 });
		const interrupted = pose();
		animator.update(0.125);
		const resumed = pose();
		animator.update(0.125);
		const settled = pose();
		animator.play('move');
		animator.update(0.25);
		const wrapped = pose();
		animator.play('once');
		animator.update(0.25);
		const spedUp = pose();
		animator.update(1);
		animator.play('once');
		const held = pose();
		animator.play('once', { restart: true });
		const restarted = pose();
		animator.play('move', { fade: 0.5 });
		animator.update(0.25);
		const aliasBlend = pose();
		animator.stop();
		const stopped = [animator.state, ...pose()];

		// Isolate the shadow pass: the caster writes no color or depth in the camera pass.
		const sun = new SunLight(0xffffff, 2, { cascades: 2 });
		sun.position.set(0, 0, 100);
		sun.castShadow = true;
		sun.shadow.mapSize.set(512, 512);
		sun.shadow.camera.far = 10;
		sun.shadow.bias = -0.0004;
		const receiverMaterial = installSunShadowPatch(new THREE.MeshStandardMaterial({ roughness: 1 }));
		const receiver = new THREE.Mesh(new THREE.PlaneGeometry(4, 2), receiverMaterial);
		receiver.position.z = -1;
		receiver.receiveShadow = true;
		const ambient = new THREE.AmbientLight(0xffffff, 0.12);
		world.add(receiver, sun, ambient);
		leftMesh.castShadow = true;
		leftMesh.material.colorWrite = leftMesh.material.depthWrite = false;
		renderer.shadowMap.enabled = true;
		renderer.shadowMap.type = THREE.PCFShadowMap;
		camera.updateMatrixWorld();
		async function shadowSamples() {
			renderer.render(world, camera);
			await renderer.readRenderTargetPixelsAsync(target, 0, 0, 128, 64, pixels);
			return [[-1.24, -0.35], [-0.42, -0.35], [-0.625, 0.48]].map(([x, y]) => {
				const ndc = new THREE.Vector3(x, y, -1).project(camera);
				const i = 4 * (Math.floor((ndc.y + 1) * 32) * 128 + Math.floor((ndc.x + 1) * 64));
				return pixels[i];
			});
		}
		const shadowBefore = await shadowSamples();
		const registration = budget.add(animator);
		animator.play('move');
		const shadowUpdates = budget.update(0.5);
		const shadowAfter = await shadowSamples();
		world.remove(receiver, sun, ambient);
		receiver.geometry.dispose(); receiverMaterial.dispose(); sun.dispose();
		leftMesh.material.colorWrite = leftMesh.material.depthWrite = true;
		registration.configure({ enabled: false });
		budget.update(1);
		animator.play('back');
		registration.configure({ enabled: true });
		budget.update(0.25);
		const newState = pose();
		registration.configure({ minInterval: 0.5 });
		const waitBeforeRestart = budget.update(0.25);
		animator.play('back', { restart: true });
		const waitAfterRestart = budget.update(0.25);
		budget.update(0.25);
		const budgetRestart = pose();
		registration.configure({ minInterval: 0 });
		animator.play('once');
		budget.update(0.5);
		const budgetHeld = pose();
		const settledUpdates = budget.update(0.5);
		animator.stop();
		const stoppedUpdates = budget.update(0.5);
		animator.dispose(); animator.dispose();
		const detachedOnDispose = budget.size;
		const replacement = left.createAnimator(states);
		replacement.play('move');
		budget.add(replacement);
		budget.update(0.5);
		a.dispose(); a.dispose(); b.dispose();
		let closedLease = false;
		try { a.instantiate(); } catch { closedLease = true; }
		left.dispose(); left.dispose();
		const detachedWithInstance = budget.size;
		budget.dispose();
		replacement.update(1);
		const disposedAnimation = [replacement.state, ...pose()];
		reject(() => replacement.play('move'));
		reject(() => left.createAnimator(states));
		const intermediate = { ...stats, imageWidth: bitmap.width, children: world.children.length };
		const retained = await cache.load('model.gltf');
		const third = retained.instantiate();
		const retainedGeometry = third.scene.getObjectByName('Surface').geometry === rightMesh.geometry;
		third.dispose(); retained.dispose(); right.dispose();
		const final = { ...stats, imageWidth: bitmap.width, children: world.children.length };
		const loadedAgain = await cache.load('model.gltf');
		const fresh = loadedAgain.instantiate();
		const newGeometry = fresh.scene.getObjectByName('Surface').geometry !== leftMesh.geometry;
		fresh.dispose(); loadedAgain.dispose();
		let retryRejected = false;
		try { await cache.load('retry.glb'); } catch { retryRejected = true; }
		const recovered = await cache.load('retry.glb');
		const binary = recovered.instantiate();
		const embedded = binary.scene.getObjectByName('Surface').material.map.image.width;
		binary.dispose(); recovered.dispose();
		const glError = renderer.getContext().getError();
		target.dispose(); renderer.dispose();
		return { shared, invalidIndex, animated, independent, scenes, before, after, intermediate, final, closedLease, retainedGeometry, newGeometry, retryRejected, embedded, glError,
			errorsFromAPI, blendStart, blended, interrupted, resumed, settled, wrapped, spedUp, held, restarted, aliasBlend, stopped, disposedAnimation, shadowBefore, shadowAfter,
			deferred, deferredUpdates, sampledUpdates, shadowUpdates, newState, waitBeforeRestart, waitAfterRestart, budgetRestart, budgetHeld,
			settledUpdates, stoppedUpdates, detachedOnDispose, detachedWithInstance };
	});
	assert.deepEqual(errors, []);
	assert.deepEqual(result.shared, [true, true]);
	assert.equal(result.invalidIndex, 'RangeError');
	assert.deepEqual(result.scenes, ['alternate', 'default', 2, 3]);
	assert.deepEqual(result.independent, [0, 0]);
	assert.deepEqual(result.animated, [0.375, 0.5]);
	assert.deepEqual(result.deferred, result.before);
	assert.deepEqual([result.deferredUpdates, result.sampledUpdates, result.shadowUpdates], [0, 1, 1]);
	assert.deepEqual(result.newState, [-0.1875, 0.25]);
	assert.deepEqual([result.waitBeforeRestart, result.waitAfterRestart], [0, 0]);
	assert.deepEqual(result.budgetRestart, [-0.375, 0.5]);
	assert.deepEqual(result.budgetHeld, [0.75, 1]);
	assert.deepEqual([result.settledUpdates, result.stoppedUpdates, result.detachedOnDispose, result.detachedWithInstance], [0, 0, 0, 0]);
	assert.deepEqual(result.blendStart, result.animated);
	assert.deepEqual(result.blended, [0.1875, 0.375]);
	assert.deepEqual(result.interrupted, result.blended);
	assert.deepEqual(result.resumed, [0.375, 0.625]);
	assert.deepEqual(result.settled, [0.65625, 0.875]);
	assert.deepEqual(result.wrapped, [0.09375, 0.125]);
	assert.deepEqual(result.spedUp, [0.375, 0.5]);
	assert.deepEqual(result.held, [0.75, 1]);
	assert.deepEqual(result.restarted, [0, 0]);
	assert.deepEqual(result.aliasBlend, [0.28125, 0.375]);
	assert.deepEqual(result.stopped, [null, 0, 0]);
	assert.deepEqual(result.disposedAnimation, result.stopped);
	assert.deepEqual(result.errorsFromAPI, ['RangeError', 'Error', 'RangeError', 'Error', 'Error']);
	const [oldShadow, boneLit, morphLit] = result.shadowBefore;
	const [oldLit, boneShadow, morphShadow] = result.shadowAfter;
	assert.ok(oldLit - oldShadow > 45 && boneLit - boneShadow > 45 && morphLit - morphShadow > 45,
		JSON.stringify({ shadowBefore: result.shadowBefore, shadowAfter: result.shadowAfter }));
	assert.ok(result.before.halves.every(count => count > 100), JSON.stringify(result));
	assert.equal(result.after.sums[1], result.before.sums[1]);
	assert.ok(result.after.halves[0] > result.before.halves[0] * 1.15, JSON.stringify(result));
	assert.ok(result.after.sums[0] / result.after.halves[0] > result.before.sums[0] / result.before.halves[0] + 8, JSON.stringify(result));
	assert.deepEqual(result.intermediate, { geometry: 0, material: 0, texture: 0, boneTexture: 1, imageWidth: 2, children: 1 });
	assert.deepEqual(result.final, { geometry: 1, material: 1, texture: 1, boneTexture: 1, imageWidth: 0, children: 0 });
	assert.equal(result.closedLease && result.retainedGeometry && result.newGeometry && result.retryRejected, true);
	assert.equal(result.embedded, 2);
	assert.equal(result.glError, 0);
	assert.deepEqual(Object.fromEntries(requests), {
		'/gltf-fixture/model.gltf': 2, '/gltf-fixture/mesh.bin': 2, '/gltf-fixture/albedo.png': 2, '/gltf-fixture/retry.glb': 2
	});
	console.log('glTF WebGL OK: import/retry, clip transitions, budgeted skin/morph in color and cascade shadows, disposal');

	await assert.rejects(page.evaluate(async url => {
		const { createGLTFCache } = await import('/src/threeForge.js');
		await createGLTFCache().load(url);
	}, packedURL), /setMeshoptDecoder/);
	assert.equal(decoderRequests, 0, 'Unconfigured caches must not fetch Meshopt');
	const plain = [], meshopt = [];
	let reference;
	for (let i = 0; i < 5; i++) {
		for (const compressed of [i % 2 === 1, i % 2 === 0]) {
			const url = compressed ? packedURL : plainURL;
			const previous = decoderRequests;
			requests.clear();
			await page.reload();
			const sample = await page.evaluate(measurePine, { url, compressed });
			assert.deepEqual(errors, []);
			assert.equal(decoderRequests - previous, Number(compressed), `Decoder requests: ${url}`);
			assert.deepEqual(Object.fromEntries(requests), { [url]: 2 }, 'One transfer per load/dispose cycle');
			for (const cycle of sample.cycles) {
				reference ??= cycle;
				assert.deepEqual(cycle.hashes, reference.hashes, `Vertex or frame mismatch: ${url}`);
				assert.equal(cycle.triangles, 138, `Missing pine triangles: ${url}`);
			}
			(compressed ? meshopt : plain).push(sample);
		}
	}
	const decoderBytes = statSync(new URL(import.meta.resolve('three/addons/libs/meshopt_decoder.module.js'))).size;
	const metrics = samples => ({
		firstFrameMs: timings(samples.map(s => s.cycles[0].ms)), reloadMs: timings(samples.map(s => s.cycles[1].ms))
	});
	console.log(JSON.stringify({
		model: 'northern-pine@1', triangles: reference.triangles, backend: 'SwiftShader', browser: browser.version(),
		node: process.version, cpu: cpus()[0]?.model, platform: process.platform, arch: process.arch,
		plain: { glbBytes: pine.length, ...metrics(plain) },
		meshopt: { glbBytes: packed.length, decoderBytes, coldBytes: packed.length + decoderBytes,
			decoderMs: timings(meshopt.map(s => s.decoderMs)), ...metrics(meshopt) }
	}, null, 2));
} finally {
	await browser?.close();
	await new Promise(resolve => server.close(resolve));
}
