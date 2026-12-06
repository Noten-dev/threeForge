import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';

// glTF с внешними буфером/текстурой и тот же ассет в формате GLB.
function fixture() {
	const json = {
		asset: { version: '2.0' }, scene: 1,
		scenes: [{ name: 'alternate', nodes: [0] }, { name: 'default', nodes: [0, 3] }],
		nodes: [{ name: 'Rig', children: [1, 2] }, { name: 'Surface', mesh: 0, skin: 0 }, {}, { name: 'Marker' }],
		skins: [{ joints: [2] }], meshes: [], animations: [], buffers: [], bufferViews: [], accessors: [],
		materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, extensions: { KHR_materials_unlit: {} } }],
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
	const bin = Buffer.concat(parts);
	return { json, bin };
}

function makeGLB(json, bin, png) {
	const align = size => Math.ceil(size / 4) * 4;
	const bufferView = json.bufferViews.length;
	const text = Buffer.from(JSON.stringify({ ...json,
		buffers: [{ byteLength: bin.length + png.length }],
		bufferViews: [...json.bufferViews, { buffer: 0, byteOffset: bin.length, byteLength: png.length }],
		images: [{ bufferView, mimeType: 'image/png' }]
	}));
	const binLength = align(bin.length + png.length), jsonLength = align(text.length);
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
	bin.copy(out, 28 + jsonLength);
	png.copy(out, 28 + jsonLength + bin.length);
	return out;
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
	const { json, bin } = fixture();
	const requests = new Map();
	let recover = false;
	let png, glb;
	await page.route('**/gltf-fixture/**', route => {
		const { pathname, search } = new URL(route.request().url());
		requests.set(pathname + search, (requests.get(pathname + search) ?? 0) + 1);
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
	glb = makeGLB(json, bin, png);
	const result = await page.evaluate(async () => {
		const THREE = await import('three');
		const { createGLTFCache } = await import('/src/threeForge.js');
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
		const mixer = new THREE.AnimationMixer(left.scene);
		mixer.clipAction(left.animations[0]).play();
		mixer.update(0.5);
		const animated = [leftMesh.skeleton.bones[0].position.x, rightMesh.skeleton.bones[0].position.x,
			leftMesh.morphTargetInfluences[0], rightMesh.morphTargetInfluences[0]];
		const after = await render();
		const scenes = [left.scene.name, right.scene.name, left.animations[0].tracks.length, right.animations[0].tracks.length];
		mixer.stopAllAction();
		mixer.uncacheRoot(left.scene);
		a.dispose(); a.dispose(); b.dispose();
		let closedLease = false;
		try { a.instantiate(); } catch { closedLease = true; }
		left.dispose(); left.dispose();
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
		return { shared, invalidIndex, animated, scenes, before, after, intermediate, final, closedLease, retainedGeometry, newGeometry, retryRejected, embedded, glError };
	});
	assert.deepEqual(errors, []);
	assert.deepEqual(result.shared, [true, true]);
	assert.equal(result.invalidIndex, 'RangeError');
	assert.deepEqual(result.scenes, ['alternate', 'default', 2, 3]);
	assert.deepEqual(result.animated, [0.375, 0, 0.5, 0]);
	assert.ok(result.before.halves.every(count => count > 100), JSON.stringify(result));
	assert.equal(result.after.sums[1], result.before.sums[1]);
	assert.ok(result.after.sums[0] / result.after.halves[0] > result.before.sums[0] / result.before.halves[0] + 8, JSON.stringify(result));
	assert.deepEqual(result.intermediate, { geometry: 0, material: 0, texture: 0, boneTexture: 1, imageWidth: 2, children: 1 });
	assert.deepEqual(result.final, { geometry: 1, material: 1, texture: 1, boneTexture: 1, imageWidth: 0, children: 0 });
	assert.equal(result.closedLease && result.retainedGeometry && result.newGeometry && result.retryRejected, true);
	assert.equal(result.embedded, 2);
	assert.equal(result.glError, 0);
	assert.deepEqual(Object.fromEntries(requests), {
		'/gltf-fixture/model.gltf': 2, '/gltf-fixture/mesh.bin': 2, '/gltf-fixture/albedo.png': 2, '/gltf-fixture/retry.glb': 2
	});
	console.log('glTF WebGL OK: external + GLB, dedup/retry, independent skin/morph, render, last-reference disposal');
} finally {
	await browser?.close();
	await new Promise(resolve => server.close(resolve));
}
