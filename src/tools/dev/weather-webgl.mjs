/** Реальные GLSL-программы r186, изображения и проверки отсечения осадков. */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';

const out = process.env.WEATHER_OUTPUT || '/tmp/threeforge-weather';
await mkdir(out, { recursive: true });
const server = createDevServer();
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
let browser;
try {
	browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox'] });
	const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
	const errors = [];
	page.on('pageerror', e => errors.push(e.message));
	page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
	await page.route('**/weather-test.html', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><style>body{margin:0}</style><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/webgpu":"/node_modules/three/build/three.webgpu.js"}}</script>` }));
	await page.goto(`http://127.0.0.1:${server.address().port}/weather-test.html`);
	await page.evaluate(async () => {
		const THREE = await import('three');
		const TF = await import('/src/threeForge.js');
		const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
		renderer.setSize(960, 640); document.body.appendChild(renderer.domElement);
		const scene = new THREE.Scene(); scene.background = new THREE.Color(0x273542);
		const camera = new THREE.PerspectiveCamera(60, 1.5, 0.1, 250);
		camera.position.set(0, 3, 12); camera.lookAt(0, 3, -20);
		const ground = new THREE.Mesh(new THREE.PlaneGeometry(160, 160), new THREE.MeshBasicMaterial({ color: 0x334849 }));
		ground.rotation.x = -Math.PI / 2; scene.add(ground);
		const grid = new THREE.GridHelper(160, 40, 0x718586, 0x455c60); grid.position.y = 0.01; scene.add(grid);
		for (let i = 0; i < 9; i++) {
			const box = new THREE.Mesh(new THREE.BoxGeometry(2, 5 + i % 3, 2), new THREE.MeshBasicMaterial({ color: i % 2 ? 0x3e5568 : 0x4c6571 }));
			box.position.set((i % 3 - 1) * 9, (5 + i % 3) / 2, -4 - Math.floor(i / 3) * 14); scene.add(box);
		}
		const pm = new TF.ParticleManager({ scene, camera, quality: 'high' });
		const w = new TF.WeatherManager({ particles: pm, camera, groundFn: () => 0, waterLevel: -1, splashes: true, wind: { speed: 3, direction: 20, gusts: 0 } });
		window.h = { renderer, scene, camera, pm, w, THREE, TF,
			render(mode) { w.setMode(mode, true); w.update(0); pm.update(0); renderer.render(scene, camera); return renderer.getContext().getError(); },
			pixels() { const gl = renderer.getContext(), data = new Uint8Array(960 * 640 * 4); gl.readPixels(0, 0, 960, 640, gl.RGBA, gl.UNSIGNED_BYTE, data); return data; }
		};
	});
	for (const mode of ['clear', 'rain', 'snow', 'storm']) {
		const result = await page.evaluate(mode => {
			const h = window.h; h.render(mode);
			for (let i = 0; i < 120; i++) { h.w.update(1 / 60); h.pm.fixedUpdate(1 / 60); h.pm.update(1 / 60); }
			h.renderer.render(h.scene, h.camera);
			return { gl: h.renderer.getContext().getError(), gpu: h.pm.getStats().gpu };
		}, mode);
		assert.equal(result.gl, 0); if (mode !== 'clear') assert.ok(result.gpu > 0);
		await page.locator('canvas').screenshot({ path: `${out}/${mode}.png` });
	}
	const visibility = await page.evaluate(() => {
		const h = window.h;
		h.w.splashSystem.clear();
		h.render('clear'); const clear = h.pixels();
		const changed = image => { let count = 0; for (let i = 0; i < image.length; i += 4) if (Math.abs(image[i] - clear[i]) + Math.abs(image[i + 1] - clear[i + 1]) + Math.abs(image[i + 2] - clear[i + 2]) > 6) count++; return count; };
		h.render('rain'); const rain = changed(h.pixels());
		h.render('snow'); const snow = changed(h.pixels());
		h.w.setGround(() => 1000); h.render('snow'); const clipped = changed(h.pixels());
		h.w.setGround(null); h.render('snow'); const restored = changed(h.pixels());
		// Нулевая скорость: fallback направления streak не порождает NaN.
		h.w.configure({ rain: { speed: 0 }, wind: { speed: 0 } }); h.render('rain');
		const gl = h.renderer.getContext().getError();
		return { rain, snow, clipped, restored, gl };
	});
	assert.ok(visibility.rain > 100 && visibility.snow > 100, JSON.stringify(visibility));
	assert.equal(visibility.clipped, 0, 'particles below the surface must disappear');
	assert.ok(visibility.restored > 100); assert.equal(visibility.gl, 0);
	// CPU/additive и standalone-поля также должны компилироваться в r186.
	await page.evaluate(() => {
		const h = window.h;
		for (const mode of ['sprite', 'streak']) for (const additive of [false, true]) {
			const f = h.pm.createField({ mode, additive, capacity: 20 }); f.setIntensity(1);
		}
		const sys = h.pm.createSystem({ additive: true, capacity: 10 });
		sys.burst({ position: new h.THREE.Vector3(0, 3, 0), life: 1, size0: 1 }, 3);
		h.pm.update(0); h.renderer.render(h.scene, h.camera);
		h.w.dispose(); h.pm.dispose(); h.renderer.dispose();
	});
	assert.deepEqual(errors, []);
	await page.goto(`http://127.0.0.1:${server.address().port}/examples/forge-showcase.html?zone=weather&cam=close`);
	await page.waitForFunction(() => window.__ready === true);
	await page.getByRole('button', { name: 'Дождь', exact: true }).first().click();
	await page.getByLabel('Сила осадков', { exact: true }).fill('0.4');
	await page.getByLabel('Скорость дождя', { exact: true }).fill('12');
	await page.getByLabel('Скорость ветра', { exact: true }).fill('6');
	const settings = await page.evaluate(() => {
		const weather = window.__dbg.engine.systems.map(entry => entry.system).find(system => system.rainField);
		return weather.getSettings();
	});
	assert.equal(settings.intensity, 0.4); assert.equal(settings.rain.speed, 12); assert.equal(settings.wind.speed, 6);
	await page.getByRole('button', { name: 'Автоветер', exact: true }).click();
	await page.getByLabel('Размер снежинок', { exact: true }).fill('0.3');
	await page.getByRole('button', { name: 'Снег', exact: true }).first().click();
	await page.evaluate(() => {
		const weather = window.__dbg.engine.systems.map(entry => entry.system).find(system => system.rainField);
		if (weather.getSettings().wind.speed !== null || weather.getSettings().snow.size[1] !== 0.3) throw new Error('Showcase controls did not update weather');
		weather.setMode('snow', true);
		// Capture the selected mode without queuing more SwiftShader frames during the screenshot.
		window.__dbg.engine.stop().frame(1 / 60);
	});
	await page.locator('canvas').first().screenshot({ path: `${out}/showcase-snow.png`, timeout: 120000 });
	await page.evaluate(() => window.__dispose());
	assert.deepEqual(errors, []);
	console.log('Weather WebGL OK:', visibility, `screenshots: ${out}`);
} finally {
	if (browser) await browser.close();
	await new Promise(resolve => server.close(resolve));
}
