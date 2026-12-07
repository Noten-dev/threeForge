/** Реальный рендер моделей и интеграция с галереей Showcase. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';
import { createModel } from '../../threeForge.js';
import { createCatalogVariant, readCatalogRecipe, searchModelCatalog } from './model-catalog-data.mjs';
import { describeModel } from './model-scene.js';

const out = process.env.MODELS_OUTPUT || '/tmp/threeforge-models';
await mkdir(out, { recursive: true });
const run = promisify(execFile);
const catalogTool = async (tool, ...args) => {
	const { stdout } = await run(process.execPath, [
		fileURLToPath(new URL(`./${tool}.mjs`, import.meta.url)), ...args
	]);
	return JSON.parse(stdout);
};

async function verifyCatalogVariant() {
	const root = await mkdtemp(join(tmpdir(), 'threeforge-variant-webgl-'));
	try {
		const catalog = new URL('../../../catalog/', import.meta.url);
		await mkdir(join(root, 'models'));
		await mkdir(join(root, 'components'));
		for (const ref of ['rover-axle@1', 'rover-axle@2', 'rover-wheel@1', 'rover-wheel@2']) {
			const path = `components/${ref}.json`;
			await cp(new URL(path, catalog), join(root, path));
		}
		const source = join(root, 'models/rover@1.json');
		const entry = JSON.parse(await readFile(new URL('models/rover@1.json', catalog), 'utf8'));
		entry.recipe.overrides = { 'axle/shaft': { geometry: { radius: 0.09 } } };
		const original = JSON.stringify(entry);
		await writeFile(source, original);
		const patch = {
			title: 'Ровер для бездорожья',
			dependencies: { axle: 'rover-axle@2' },
			overrides: { 'axle/wheel': { position: [1.05, 0, 0] }, 'axle/shaft': { geometry: { height: 2.1 } } }
		};
		const { manifest, preview } = await createCatalogVariant('rover@1', 'rover-trail@1', patch, root);
		assert.equal(await readFile(source, 'utf8'), original);
		const published = JSON.parse(await readFile(manifest, 'utf8'));
		assert.deepEqual(published.dependencies, { axle: 'rover-axle@2' });
		assert.deepEqual(published.recipe.overrides['axle/shaft'].geometry, { radius: 0.09, height: 2.1 });
		assert.deepEqual((await searchModelCatalog('бездорожья', root)).map(({ ref }) => ref), ['rover-trail@1']);
		const report = async ref => {
			const model = createModel(await readCatalogRecipe(ref, root));
			try { return describeModel(model); }
			finally { model.dispose(); }
		};
		const before = await report('rover@1'), after = await report('rover-trail@1');
		const tire = ({ tree }) => tree.children.find(node => node.recipePath === 'axle')
			.children.find(node => node.recipePath === 'axle/wheel')
			.children.find(node => node.recipePath === 'axle/wheel/tire');
		assert.ok(after.bounds.size[0] > before.bounds.size[0]);
		assert.notEqual(tire(before).triangles, tire(after).triangles);
		return 'data:image/png;base64,' + await readFile(preview, 'base64');
	} finally { await rm(root, { recursive: true, force: true }); }
}

const server = createDevServer();
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
let browser;
try {
	browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox'] });
	const page = await browser.newPage({ viewport: { width: 1000, height: 650 } });
	const errors = [];
	const warnings = [];
	page.on('pageerror', e => errors.push(e.message));
	page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
	page.on('console', m => { if (m.type() === 'warning') warnings.push(m.text()); });
	await page.route('**/models-test.html', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><style>body{margin:0}</style><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/addons/":"/node_modules/three/examples/jsm/"}}</script>` }));
	const origin = `http://127.0.0.1:${server.address().port}`;
	await page.goto(origin + '/models-test.html');
	const result = await page.evaluate(async () => {
		const THREE = await import('three'), TF = await import('/src/threeForge.js');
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
	const merge = await page.evaluate(async () => {
		const THREE = await import('three'), TF = await import('/src/threeForge.js');
		const width = 256, height = 192;
		const renderer = new THREE.WebGLRenderer({ preserveDrawingBuffer: true });
		renderer.setSize(width, height);
		document.body.appendChild(renderer.domElement);
		const scene = new THREE.Scene();
		const camera = new THREE.OrthographicCamera(-4, 4, 3, -3, 0.1, 20);
		camera.position.z = 8;
		const swatch = document.createElement('canvas');
		swatch.width = swatch.height = 2;
		const paint = swatch.getContext('2d');
		paint.fillStyle = '#ff0000'; paint.fillRect(0, 0, 1, 2);
		paint.fillStyle = '#00ff00'; paint.fillRect(1, 0, 1, 2);
		const texture = new THREE.CanvasTexture(swatch);
		texture.minFilter = texture.magFilter = THREE.NearestFilter;
		texture.generateMipmaps = false;
		// ShaderMaterial допускает отсутствующий uv через defaultAttributeValues,
		// поэтому один материал можно корректно рендерить на траве и коробках.
		const material = new THREE.ShaderMaterial({
			uniforms: { map: { value: texture } },
			vertexShader: 'varying vec2 vMapUv; void main() { vMapUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
			fragmentShader: 'uniform sampler2D map; varying vec2 vMapUv; void main() { gl_FragColor = texture2D(map, vMapUv); }'
		});
		const recipe = { material, parts: [
			{ type: 'box', geometry: { width: 2, height: 2, depth: 1 }, position: [1.5, 0, 0], mirror: 'x' },
			{ type: 'grass', position: [0, -2, 0] }
		] };
		const gl = renderer.getContext();
		const target = new THREE.WebGLRenderTarget(width, height);
		renderer.setRenderTarget(target);
		const render = model => {
			scene.add(model);
			renderer.render(scene, camera);
			const rgba = new Uint8Array(width * height * 4);
			renderer.readRenderTargetPixels(target, 0, 0, width, height, rgba);
			return { rgba, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, gl: gl.getError() };
		};
		const plainModel = TF.createModel(recipe), mergedModel = TF.createModel({ ...recipe, merge: true });
		const plain = render(plainModel);
		plainModel.dispose();
		const merged = render(mergedModel);
		let different = 0, green = 0;
		for (let i = 0; i < plain.rgba.length; i += 4) {
			if (plain.rgba[i + 1] > 200 && plain.rgba[i] < 10) green++;
			if (plain.rgba[i] !== merged.rgba[i] || plain.rgba[i + 1] !== merged.rgba[i + 1] || plain.rgba[i + 2] !== merged.rgba[i + 2]) different++;
		}
		renderer.setRenderTarget(null);
		renderer.render(scene, camera);
		target.dispose(); mergedModel.dispose(); material.dispose(); texture.dispose(); renderer.dispose();
		return { different, green, calls: [plain.calls, merged.calls],
			triangles: [plain.triangles, merged.triangles], gl: [plain.gl, merged.gl] };
	});
	assert.deepEqual(merge.gl, [0, 0], JSON.stringify({ merge, errors, warnings }));
	assert.ok(merge.green > 1000 && merge.different < 16, JSON.stringify(merge));
	assert.deepEqual(merge.calls, [3, 2]);
	assert.equal(merge.triangles[0], merge.triangles[1]);
	await page.locator('canvas').last().screenshot({ path: `${out}/merge.png` });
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
	const beacon = ['--catalog', 'prefab:field-beacon@2'];
	const [inspection, catalogPreview, prefabInput] = await Promise.all([
		catalogTool('model-recipe', ...beacon),
		catalogTool('model-preview', ...beacon, '--out', join(out, 'field-beacon')),
		catalogTool('model-catalog', 'export-prefab', 'field-beacon@2')
	]);
	assert.equal(inspection.tree.name, 'FieldBeacon');
	assert.equal(inspection.meshes, 6);
	assert.equal(inspection.triangles, 192);
	assert.equal(inspection.materials, 3);
	const rounded = values => values.map(n => Math.round(n * 10) / 10 + 0);
	assert.deepEqual(rounded(inspection.bounds.min), [2.8, 0, -3.2]);
	assert.deepEqual(rounded(inspection.bounds.size), [2.4, 2.8, 2.4]);
	assert.deepEqual(inspection.animations.map(({ name }) => name), ['Signal']);
	assert.deepEqual(inspection.prefab.sockets.top.position, [4, 2.8, -2]);
	const [farReport] = inspection.lod;
	assert.equal(farReport.distance, 32);
	assert.equal(farReport.triangles, 48);
	assert.deepEqual(rounded(farReport.bounds.min), rounded(inspection.bounds.min));
	assert.deepEqual(rounded(farReport.bounds.size), rounded(inspection.bounds.size));
	const catalogImages = await Promise.all(Object.entries(catalogPreview.images).map(async ([view, file]) =>
		[view, 'data:image/png;base64,' + await readFile(file, 'base64')]));
	const variantImage = await verifyCatalogVariant();
	await page.goto(origin + '/models-test.html');
	const prefab = await page.evaluate(async input => {
		const { createModelPrefab, PhysicsWorld } = await import('/src/threeForge.js');
		const { Group, PerspectiveCamera, Scene, Vector3, WebGLRenderer } = await import('three');
		const parent = new Group(), physics = new PhysicsWorld();
		const [a, b] = await Promise.all([
			createModelPrefab(input, { parent, physics }),
			createModelPrefab(input, { parent, physics, position: [8, 0, 0] })
		]);
		const lensA = a.model.getObjectByName('Lens'), lensB = b.model.getObjectByName('Lens');
		const initial = lensB.quaternion.clone();
		let disposals = 0;
		lensA.geometry.addEventListener('dispose', () => disposals++);
		a.animator.play('signal');
		b.animator.play('signal');
		a.animator.update(0.6);
		const isolated = lensA.quaternion.angleTo(initial) > 0.1 && lensB.quaternion.angleTo(initial) < 1e-6;
		const socket = b.sockets.top.getWorldPosition(new Vector3()).toArray();
		const shared = lensA.geometry === lensB.geometry;
		a.dispose();
		const afterFirst = [disposals, parent.children.length, physics.bodies.length];
		b.animator.update(0.6);
		const renderer = new WebGLRenderer();
		renderer.setSize(128, 128);
		const scene = new Scene();
		scene.add(parent);
		const camera = new PerspectiveCamera(35, 1, 0.1, 100);
		const render = () => {
			renderer.render(scene, camera);
			return renderer.info.render.triangles;
		};
		camera.position.set(12, 1.4, 8);
		camera.lookAt(12, 1.4, -2);
		const near = render();
		const farCamera = new PerspectiveCamera();
		farCamera.position.set(8, 0, 32);
		const farLevel = b.updateLOD(farCamera);
		const far = render(); // Вспомогательный проход с близкой камерой не меняет LOD.
		const hit = physics.raycast(new Vector3(12, 4, -2), new Vector3(0, -1, 0), 5)?.body === b.colliders.base;
		const returned = b.updateLOD(camera);
		const back = render();
		renderer.dispose();
		const survived = lensB.quaternion.angleTo(initial) > 0.1;
		let badClip = '';
		try {
			await createModelPrefab({ ...input, prefab: { ...input.prefab, animations: { signal: { clip: 'Missing' } } } }, { parent, physics });
		} catch (error) { badClip = error.message; }
		let badLOD = '';
		try {
			const { kind, url } = input;
			await createModelPrefab({ ...input, prefab: { ...input.prefab, lod: [
				...input.prefab.lod, { distance: 64, model: { kind, url, scene: 9 } }
			] } }, { parent, physics });
		} catch (error) { badLOD = error.message; }
		const { kind, url } = input;
		const mixed = await createModelPrefab({ ...input, prefab: { lod: [{ distance: 32, model: { kind, url, scene: 0 } }] } });
		const importedFar = mixed.updateLOD(farCamera) === 1 && mixed.root.getObjectByName('BaseOnly').visible;
		mixed.dispose();
		const afterError = [disposals, parent.children.length, physics.bodies.length];
		b.dispose();
		const afterLast = [disposals, parent.children.length, physics.bodies.length];
		const reloaded = await createModelPrefab(input, { parent, physics });
		const freshGeometry = reloaded.model.getObjectByName('Lens').geometry !== lensA.geometry;
		reloaded.dispose();
		return { isolated, socket, shared, afterFirst, survived, badClip, afterError, afterLast, freshGeometry,
			near, far, back, farLevel, returned, hit, importedFar, badLOD };
	}, prefabInput);
	assert.equal(prefab.isolated, true);
	assert.deepEqual(prefab.socket, [12, 2.8, -2]);
	assert.equal(prefab.shared, true);
	assert.deepEqual(prefab.afterFirst, [0, 1, 1]);
	assert.equal(prefab.survived, true);
	assert.match(prefab.badClip, /клип.*Missing/);
	assert.deepEqual(prefab.afterError, [0, 1, 1]);
	assert.deepEqual(prefab.afterLast, [1, 0, 0]);
	assert.equal(prefab.freshGeometry, true);
	assert.deepEqual([prefab.near, prefab.far, prefab.back], [192, 48, 192]);
	assert.deepEqual([prefab.farLevel, prefab.returned], [1, 0]);
	assert.equal(prefab.hit, true);
	assert.equal(prefab.importedFar, true);
	assert.match(prefab.badLOD, /нет сцены 9/);
	const batch = await page.evaluate(async input => {
		const { createModelPrefab, createModelPrefabBatch } = await import('/src/threeForge.js');
		const { HemisphereLight, OrthographicCamera, Scene, WebGLRenderer } = await import('three');
		const { animations, ...prefab } = input.prefab;
		const lod = prefab.lod.map(({ model, ...level }) => ({
			...level, model: { ...model, recipe: { ...model.recipe, scale: [-1, 1, 1] } }
		}));
		const descriptor = { ...input, prefab: { ...prefab, lod } };
		const placements = Array.from({ length: 12 }, (_, i) => ({
			position: [(i % 6) * 5, 0, Math.floor(i / 6) * 12], rotation: [0, i * 0.23, 0]
		}));
		const scene = new Scene();
		scene.add(new HemisphereLight(0xffffff, 0x778897, 2));
		const loose = await Promise.all(placements.map(pose => createModelPrefab(descriptor, { ...pose, parent: scene })));
		const batch = await createModelPrefabBatch(descriptor, { placements, parent: scene });
		const source = loose[0].model.getObjectByName('Lens').geometry;
		let disposalCount = 0;
		source.addEventListener('dispose', () => disposalCount++);
		const sharesGeometry = batch.root.getObjectByName('Lens').geometry === source;
		const camera = new OrthographicCamera(-18, 18, 12, -12, 0.1, 100);
		camera.position.set(12.5, 30, 26);
		camera.lookAt(12.5, 0, 6);
		const selector = new OrthographicCamera();
		selector.position.set(0, 0, -6);
		const renderer = new WebGLRenderer();
		const width = 256, height = 192;
		renderer.setSize(width, height);
		const gl = renderer.getContext();
		const raster = new Uint8Array(width * height * 4);
		const compare = () => {
			batch.root.visible = false;
			for (const instance of loose) instance.root.visible = true;
			renderer.render(scene, camera);
			const separate = new Uint8Array(raster.length);
			gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, separate);
			const reference = [renderer.info.render.calls, renderer.info.render.triangles];
			batch.root.visible = true;
			for (const instance of loose) instance.root.visible = false;
			renderer.render(scene, camera);
			gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, raster);
			let different = 0, coverage = 0;
			for (let i = 0; i < raster.length; i += 4) {
				if (raster[i] + raster[i + 1] + raster[i + 2] > 0) coverage++;
				if (Math.abs(raster[i] - separate[i]) + Math.abs(raster[i + 1] - separate[i + 1]) + Math.abs(raster[i + 2] - separate[i + 2]) > 12) different++;
			}
			return { reference, instanced: [renderer.info.render.calls, renderer.info.render.triangles], different, coverage };
		};
		const near = compare();
		selector.position.z = -20;
		const changed = batch.updateLOD(selector);
		const expectedChanged = loose.reduce((sum, instance) => sum + instance.updateLOD(selector), 0);
		const mixed = compare();
		const glError = gl.getError();
		for (const instance of loose) instance.dispose();
		const keptByBatch = disposalCount === 0;
		batch.dispose();
		renderer.dispose();
		return { near, mixed, changed, expectedChanged, sharesGeometry, keptByBatch, disposalCount, glError };
	}, prefabInput);
	assert.deepEqual(batch.near.reference, [72, 2304]);
	assert.deepEqual(batch.near.instanced, [6, 2304]);
	assert.equal(batch.changed, batch.expectedChanged);
	assert.ok(batch.changed > 0 && batch.changed < 12);
	assert.deepEqual(batch.mixed.instanced, [10, batch.mixed.reference[1]]);
	for (const result of [batch.near, batch.mixed]) {
		assert.ok(result.coverage > 500 && result.different < 40, JSON.stringify(result));
	}
	assert.equal(batch.sharesGeometry, true);
	assert.equal(batch.keptByBatch, true);
	assert.equal(batch.disposalCount, 1);
	assert.equal(batch.glError, 0);
	const previews = await page.evaluate(async ({ importedImages, variantImage }) => {
		const { createModelPreview } = await import('/src/tools/dev/model-preview-render.js');
		const { createModel } = await import('/src/threeForge.js');
		const model = createModel({ position: [120, -40, 30], geometry: { width: 1, height: 24, depth: 2 } });
		const preview = createModelPreview(model, () => model.dispose());
		const canvas = new OffscreenCanvas(768, 768);
		const context = canvas.getContext('2d', { willReadFrequently: true });
		const measure = async png => {
			const image = await createImageBitmap(await (await fetch(png)).blob());
			context.drawImage(image, 0, 0);
			const { data } = context.getImageData(0, 0, 768, 768);
			let minX = 768, minY = 768, maxX = -1, maxY = -1;
			for (let i = 0; i < data.length; i += 4) {
				if (Math.abs(data[i] - data[0]) + Math.abs(data[i + 1] - data[1]) + Math.abs(data[i + 2] - data[2]) < 12) continue;
				const x = (i / 4) % 768, y = Math.floor(i / (4 * 768));
				minX = Math.min(minX, x); minY = Math.min(minY, y);
				maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
			}
			const bounds = { size: [image.width, image.height], minX, minY, maxX, maxY };
			image.close();
			return bounds;
		};
		const recipe = {};
		try {
			for (const view of preview.views) recipe[view] = await measure(preview.draw(view));
		} finally { preview.dispose(); }
		const imported = {};
		for (const [view, image] of importedImages) imported[view] = await measure(image);
		return { recipe, imported, variant: { iso: await measure(variantImage) } };
	}, { importedImages: catalogImages, variantImage });
	for (const [kind, views] of Object.entries(previews)) {
		assert.deepEqual(Object.keys(views), kind === 'variant' ? ['iso'] : ['iso', 'front', 'side', 'top']);
		for (const { size, minX, minY, maxX, maxY } of Object.values(views)) {
			assert.deepEqual(size, [768, 768]);
			assert.ok(minX > 20 && minY > 20 && maxX < 747 && maxY < 747, JSON.stringify(views));
			assert.ok(Math.max(maxX - minX, maxY - minY) > 500, JSON.stringify(views));
		}
	}
	const { side, front } = previews.recipe;
	assert.ok(side.maxX - side.minX > 1.8 * (front.maxX - front.minX));
	assert.deepEqual(errors, []);
	console.log('Models WebGL OK:', { ...result, merge, batch: { near: batch.near, mixed: batch.mixed } }, `screenshots: ${out}`);
} finally {
	if (browser) await browser.close();
	await new Promise(resolve => server.close(resolve));
}
