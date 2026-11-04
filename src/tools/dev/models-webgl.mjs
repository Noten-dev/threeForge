/** Реальный рендер моделей и интеграция с галереей Showcase. */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';

const out = process.env.MODELS_OUTPUT || '/tmp/threeforge-models';
await mkdir(out, { recursive: true });
const server = createDevServer();
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
let browser;
try {
	browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox'] });
	const page = await browser.newPage({ viewport: { width: 1000, height: 650 } });
	const errors = [];
	page.on('pageerror', e => errors.push(e.message));
	page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
	await page.route('**/models-test.html', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><style>body{margin:0}</style><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>` }));
	const origin = `http://127.0.0.1:${server.address().port}`;
	await page.goto(origin + '/models-test.html');
	const result = await page.evaluate(async () => {
		const THREE = await import('three'), TF = await import('/src/threeforge-v2_6_0.js');
		const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
		renderer.setSize(1000, 650); renderer.shadowMap.enabled = true;
		document.body.appendChild(renderer.domElement);
		const scene = new THREE.Scene(); scene.background = new THREE.Color(0x263343);
		const camera = new THREE.PerspectiveCamera(38, 1000 / 650, 0.1, 80);
		camera.position.set(6, 5, 10); camera.lookAt(0, 0.6, 0);
		scene.add(new THREE.HemisphereLight(0xb8d8ff, 0x574536, 2.5));
		const light = new THREE.DirectionalLight(0xffedce, 3);
		light.position.set(3, 8, 4); light.castShadow = true; scene.add(light);
		const ground = new THREE.Mesh(new THREE.PlaneGeometry(50, 50), new THREE.MeshStandardMaterial({ color: 0x48515a }));
		ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
		const fog = new TF.FogManager({ density: 0.002 });
		const recipes = [
			{ preset: 'rover', position: [0, 0, 2.8], scale: 0.8 },
			{ type: 'rock', geometry: { radius: 1, detail: 2 }, position: [-2.5, 0, 0] },
			{ type: 'bush', geometry: { radius: 0.7 }, position: [0, 0, -2] },
			{ type: 'sword', scale: 1.6, position: [2.6, 0, 0], rotation: [0, -0.6, -0.15] },
			{ name: 'chest', parts: [
				{ geometry: { width: 1.5, height: 0.8, depth: 1, bevel: 0.08 }, material: { color: 0x754528 } },
				{ geometry: { width: 1.6, height: 0.3, depth: 1.1, bevel: 0.12 }, position: [0, 0.52, 0], material: { color: 0x975d30 } },
				{ geometry: { width: 0.22, height: 0.32, depth: 0.09, bevel: 0.03 }, position: [0, 0.29, 0.55], material: { color: 0xd6b561, metalness: 0.65, roughness: 0.3 } }
			] }
		];
		const models = recipes.map(recipe => TF.createModel({ ...recipe, anchor: 'base', fog, sunShadow: true }));
		const gl = renderer.getContext();
		const pixels = () => { const p = new Uint8Array(1000 * 650 * 4); gl.readPixels(0, 0, 1000, 650, gl.RGBA, gl.UNSIGNED_BYTE, p); return p; };
		renderer.render(scene, camera); const before = pixels();
		scene.add(...models); renderer.render(scene, camera); const after = pixels();
		let changed = 0;
		for (let i = 0; i < before.length; i += 4) if (Math.abs(before[i] - after[i]) + Math.abs(before[i + 1] - after[i + 1]) + Math.abs(before[i + 2] - after[i + 2]) > 10) changed++;
		return { changed, gl: gl.getError(), programs: renderer.info.programs.length };
	});
	assert.equal(result.gl, 0); assert.ok(result.changed > 10000, JSON.stringify(result));
	await page.locator('canvas').screenshot({ path: `${out}/models.png` });
	assert.deepEqual(errors, []);
	await page.goto(origin + '/examples/forge-showcase.html?shot=1&zone=props&cam=close');
	await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 });
	const gallery = await page.evaluate(() => {
		const engine = window.__dbg.engine; engine.stop();
		const group = engine.scene.getObjectByName('props-gallery');
		const chest = group.getObjectByName('rounded-chest');
		return { count: group.children.length, chestParts: chest.children.length };
	});
	assert.deepEqual(gallery, { count: 9, chestParts: 3 });
	await page.locator('canvas').first().screenshot({ path: `${out}/showcase.png` });
	await page.evaluate(() => window.__dispose());
	assert.deepEqual(errors, []);
	console.log('Models WebGL OK:', result, `screenshots: ${out}`);
} finally {
	if (browser) await browser.close();
	await new Promise(resolve => server.close(resolve));
}
