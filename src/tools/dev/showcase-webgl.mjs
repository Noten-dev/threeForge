/** Сборка всех зон, навигация API и реальные действия лаборатории в WebGL. */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';
const out = process.env.SHOWCASE_OUTPUT || '/tmp/threeforge-showcase';
// SwiftShader can take longer than Playwright's default to capture a rendered frame.
const screenshotTimeout = 120_000;
await mkdir(out, { recursive: true });
const server = createDevServer();
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
let browser;
const errors = [];
try {
	browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox'] });
	const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
	page.on('pageerror', e => errors.push(e.message));
	page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });
	const origin = `http://127.0.0.1:${server.address().port}`;
	await page.goto(origin + '/examples/forge-showcase.html?shot=1&zone=lab&cam=wide&api=WaterSurface');
	await page.waitForFunction(() => window.__showcase, null, { timeout: 120000 });
	assert.deepEqual(await page.evaluate(() => window.__showcase.errors), []);
	assert.equal(await page.evaluate(() => window.__ready), true);
	await page.waitForFunction(() => window.__dbg.world.streamer.chunks.size > 8, null, { timeout: 120000 });
	const { catalogExports, engineExports, ...result } = await page.evaluate(async () => {
		const app = window.__showcase, { world, engine, renderer, sky, TF } = app.context;
		engine.stop();
		const before = world.groundHeight(88, -98);
		app.lab.actions['terrain-raise']();
		const after = world.groundHeight(88, -98);
		const collider = world.heightfield.height(88, -98);
		app.lab.actions['terrain-reset']();
		const reset = world.groundHeight(88, -98);
		for (const preset of TF.getModelPresets()) app.lab.actions.model(preset.name);
		app.lab.actions['sky-blend'](); app.lab.actions['cloud-streaks']();
		app.lab.actions['swing']();
		for (let i = 0; i < 6; i++) engine.frame(1 / 60);
		if (!app.context.vm.visible) throw new Error("Взмах должен показывать вьюмодель");
		app.lab.actions.reflection(); engine.frame(1 / 60); app.lab.actions.reflection();
		app.lab.actions.refraction(); engine.frame(1 / 60); app.lab.actions.refraction();
		app.lab.actions['cloud-style'](); engine.frame(1 / 60); app.lab.actions['cloud-style']();
		engine.frame(1 / 60);
		return { before, after, collider, reset, zones: app.zones.length,
			catalogExports: app.catalog.exports.map(entry => entry.name).sort(), engineExports: Object.keys(TF).sort(),
			gl: renderer.getContext().getError(), layers: sky.cloudLayers.length,
			reflection: !!app.lab.water.planarReflection.texture, profile: engine.getProfile().length };
	});
	assert.ok(result.after > result.before + 1.5, JSON.stringify(result));
	assert.ok(Math.abs(result.collider - result.after) < 1e-6, JSON.stringify(result));
	assert.equal(result.before, result.reset);
	assert.deepEqual(catalogExports, engineExports, 'Showcase API catalog must cover the loaded engine exports');
	assert.equal(result.zones, 6);
	assert.equal(result.layers, 2); assert.equal(result.gl, 0); assert.ok(result.reflection); assert.ok(result.profile > 0);
	await page.evaluate(() => { const { engine, vm } = window.__showcase.context; engine.frame(0.25); if (vm.visible) throw new Error('Вьюмодель должна скрываться после взмаха вне pointer lock'); });
	await page.getByRole('searchbox', { name: 'Поиск API' }).fill('WaterSurface');
	await page.getByRole('listbox', { name: 'Экспорты API' }).selectOption('WaterSurface');
	assert.equal(await page.locator('#api-explorer h3').textContent(), 'WaterSurface');
	await page.screenshot({ path: `${out}/laboratory-api.png`, timeout: screenshotTimeout });
	await page.getByRole('searchbox', { name: 'Поиск API' }).fill('SaveStore');
	assert.equal(await page.locator('#api-explorer h3').textContent(), 'SaveStore');
	assert.equal(await page.getByRole('link', { name: /Открыть игровой пример/ }).getAttribute('href'), '/examples/last-signal.html');
	await page.getByRole('searchbox', { name: 'Поиск API' }).fill('no-such-api-xyz');
	assert.equal(await page.locator('#api-explorer article').textContent(), '');
	await page.getByRole('searchbox', { name: 'Поиск API' }).fill('');
	for (const [name, zone] of [['InstancedBatcher', 'core'], ['LightManager', 'lighting'], ['ParticleManager', 'weather'], ['PhysicsWorld', 'physics'], ['createModel', 'props'], ['WaterSurface', 'lab']]) {
		await page.evaluate(({ name }) => { window.__showcase.show(name, true); window.__dbg.engine.frame(1 / 60); }, { name });
		assert.equal(await page.evaluate(() => window.__currentZone), zone);
	}
	const reflectionPasses = await page.evaluate(() => {
		const app = window.__showcase;
		const { engine, renderer, ctl } = app.context;
		const { planarReflection } = app.lab.water;
		const render = renderer.render;
		let passes = 0;
		renderer.render = function (scene, camera) {
			if (this.getRenderTarget() === planarReflection.renderTarget) passes++;
			return render.call(this, scene, camera);
		};
		const frame = () => {
			passes = 0;
			engine.frame(1 / 60);
			return passes;
		};
		try {
			app.show('WeatherManager', true);
			const far = [frame()];
			ctl.yaw += 0.03; // Small camera motion must not defeat the distant cache.
			far.push(frame(), frame(), frame(), frame());
			app.show('WaterSurface', true);
			const near = [frame(), frame()];
			app.lab.actions.reflection();
			const disabled = frame();
			app.lab.actions.reflection();
			return { far, near, disabled, reenabled: frame() };
		} finally {
			renderer.render = render;
		}
	});
	assert.deepEqual(reflectionPasses, { far: [1, 0, 0, 0, 1], near: [1, 1], disabled: 0, reenabled: 1 });
	const combinations = await page.evaluate(() => {
		const { engine, post, weather, rig, lights, TF, renderer } = window.__showcase.context;
		post.setTAA({ enabled: true }); post.setGodRays(true);
		for (const mode of ['rain', 'snow', 'storm', 'clear']) {
			weather.setMode(mode, true); engine.frame(1 / 60);
		}
		for (const quality of ['low', 'high']) {
			TF.applyShadowQuality(quality, { rig, lights }); engine.frame(1 / 60);
		}
		post.setTAA({ enabled: false }); post.setGodRays(false); engine.frame(1 / 60);
		return renderer.getContext().getError();
	});
	assert.equal(combinations, 0);
	await page.locator('[data-action="audio"]').click();
	await page.waitForFunction(() => window.__showcase.context.audio.ctx?.state === 'running');
	// Copy before the browser presents the frame; a synchronous default-buffer
	// readback stalls the driver and produces a WebGL performance warning.
	await page.evaluate(() => {
		const { THREE } = window.__showcase.context;
		window.readCenter = async renderer => {
			const gl = renderer.getContext();
			const target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
			try {
				renderer.initRenderTarget(target);
				renderer.copyFramebufferToTexture(target.texture,
					new THREE.Vector2(gl.drawingBufferWidth >> 1, gl.drawingBufferHeight >> 1));
				return await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1, new Uint8Array(4));
			} finally {
				target.dispose();
			}
		};
	});
	const recovered = await page.evaluate(async () => {
		const { THREE, TF } = window.__showcase.context;
		const renderer = new THREE.WebGLRenderer();
		renderer.setSize(32, 32);
		renderer.setClearColor(0x102030, 0.6);
		const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
		camera.position.z = 3;
		const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ color: 0xff0000 }));
		scene.add(mesh);
		const target = new THREE.WebGLRenderTarget(8, 8);
		const post = new TF.PostPipeline({ renderer, scene, camera, quality: 'high', taa: { enabled: true },
			prepassExclude: [mesh] });
		post.trackObject(mesh);
		const projection = camera.projectionMatrix.clone(), inverse = camera.projectionMatrixInverse.clone();
		const mask = camera.layers.mask, render = renderer.render;
		const gl = renderer.getContext();
		const passed = [];
		try {
			for (const pass of ['normalRT', 'rtVelocity', 'scenePassHook']) {
				const fault = new Error(pass);
				renderer.setRenderTarget(target);
				if (pass === 'scenePassHook') post.scenePassHook = () => { throw fault; };
				else renderer.render = function (...args) {
					if (this.getRenderTarget() === post[pass]) throw fault;
					return render.apply(this, args);
				};
				let caught;
				try { post.render(); } catch (error) { caught = error; }
				renderer.render = render;
				post.scenePassHook = null;
				if (caught !== fault || renderer.getRenderTarget() !== target || !mesh.visible ||
					!camera.projectionMatrix.equals(projection) || !camera.projectionMatrixInverse.equals(inverse) ||
					camera.layers.mask !== mask || scene.overrideMaterial !== null || !renderer.shadowMap.autoUpdate ||
					!renderer.autoClearDepth || renderer.getClearAlpha() !== 0.6 ||
					renderer.getClearColor(new THREE.Color()).getHex() !== 0x102030) {
					throw new Error(`State not restored after ${pass}: ${caught}`);
				}
				post.render();
				const pixel = await window.readCenter(renderer);
				if (pixel[0] <= pixel[1] || gl.getError()) throw new Error(`Bad frame after ${pass}: ${pixel}`);
				passed.push(pass);
			}
			return passed;
		} finally {
			post.dispose(); target.dispose(); mesh.geometry.dispose(); mesh.material.dispose();
			renderer.dispose(); renderer.forceContextLoss();
		}
	});
	assert.deepEqual(recovered, ['normalRT', 'rtVelocity', 'scenePassHook']);
	const audioSession = await page.evaluate(async () => {
		const { TF } = window.__showcase.context;
		const audio = new TF.AudioManager({ maxVoices: 2, masterVolume: 0 }).unlock();
		try {
			const ctx = audio.ctx;
			audio.registerBuffer('old', ctx.createBuffer(1, 100, ctx.sampleRate));
			const old = audio.play('old', { loop: true });
			let oscillator;
			const create = ctx.createOscillator.bind(ctx);
			ctx.createOscillator = () => (oscillator = create());
			audio.playTone({ duration: 10 });
			let release;
			const decoding = new Promise(resolve => {
				ctx.decodeAudioData = () => new Promise(done => { release = done; resolve(); });
			});
			const sample = ctx.createBuffer(1, 10, ctx.sampleRate);
			const pending = audio.loadBuffer('late', 'data:audio/wav;base64,AAAA');
			await decoding;
			audio.dispose();
			audio.unlock();
			release(sample);
			const ignored = await pending === null && audio.play('late') === null;
			audio.registerBuffer('current', sample);
			const a = audio.play('current', { loop: true }), b = audio.play('current', { loop: true });
			old.stop();
			oscillator.onended();
			const limited = !!a && !!b && audio.play('current') === null;
			a.stop();
			return { ignored, limited, available: !!audio.play('current') };
		} finally { audio.dispose(); }
	});
	assert.deepEqual(audioSession, { ignored: true, limited: true, available: true });
	await page.setViewportSize({ width: 390, height: 844 });
	await page.evaluate(() => window.__dbg.engine.frame(1 / 60));
	await page.screenshot({ path: `${out}/mobile-api.png`, timeout: screenshotTimeout });
	assert.ok(await page.locator('#api-explorer').evaluate(el => el.getBoundingClientRect().right <= innerWidth));
	// Lose a populated context between *cached* distant water passes, not on
	// teleport. Only a fresh draw can provide the first post-restore reflection.
	const beforeLoss = await page.evaluate(() => {
		const app = window.__showcase;
		const { renderer, engine, post, world, ctl, weather } = app.context;
		app.lab.actions['terrain-raise']();
		app.show('WeatherManager', true);
		const pool = app.lab.water.position;
		ctl.yaw = Math.atan2(ctl.feet.x - pool.x, ctl.feet.z - pool.z);
		ctl.pitch = -0.05;
		weather.setMode('rain', true);
		post.setTAA({ enabled: true });
		engine.frame(1 / 60);
		engine.frame(1 / 60);
		const ext = renderer.getContext().getExtension('WEBGL_lose_context');
		if (!ext) throw new Error('WEBGL_lose_context unavailable');
		window.restoreGraphics = () => ext.restoreContext();
		const state = {
			feet: ctl.feet.toArray(), height: world.groundHeight(88, -98),
			history: post.taaResolveMat.uniforms.uHistoryValid.value,
			reflection: renderer.properties.has(app.lab.water.planarReflection.renderTarget),
		};
		ext.loseContext();
		return state;
	});
	assert.equal(beforeLoss.history, 1);
	assert.ok(beforeLoss.reflection);
	const recovery = page.getByRole('dialog', { name: 'Восстановление WebGL' });
	await recovery.waitFor();
	assert.equal(await page.evaluate(() => window.__ready), false);
	await page.keyboard.press('Digit2');
	await page.evaluate(() => { window.restoreGraphics(); delete window.restoreGraphics; });
	await page.waitForFunction(() => window.__ready, null, { timeout: 120000 });
	assert.equal(await recovery.count(), 0);
	const resumed = await page.evaluate(async () => {
		const { context, lab } = window.__showcase;
		const { engine, renderer, scene, ctl, world, weather, post } = context;
		const gl = renderer.getContext();
		const valid = texture => gl.isTexture(renderer.properties.get(texture).__webglTexture);
		const lights = [];
		scene.traverse(o => { if (o.isLight && o.castShadow) lights.push(o); });
		const first = {
			feet: ctl.feet.toArray(), height: world.groundHeight(88, -98),
			collision: Math.abs(world.heightfield.height(88, -98) - world.groundHeight(88, -98)) < 1e-6,
			zone: window.__currentZone, mode: weather.mode, running: engine.running,
			shadows: lights.length >= 4 && lights.every(l => l.shadow.map && valid(l.shadow.map.depthTexture)),
			reflection: valid(lab.water.planarReflection.texture),
			depth: valid(post.refractionDepthRT.depthTexture), history: post.taaResolveMat.uniforms.uHistoryValid.value,
		};
		engine.frame(1 / 60);
		const pixel = await window.readCenter(renderer);
		delete window.readCenter;
		return { ...first, nextHistory: post.taaResolveMat.uniforms.uHistoryValid.value,
			image: pixel[0] + pixel[1] + pixel[2] > 0, error: gl.getError() };
	});
	assert.deepEqual(resumed, {
		feet: beforeLoss.feet, height: beforeLoss.height, collision: true,
		zone: 'weather', mode: 'rain', running: false, shadows: true, reflection: true,
		depth: true, history: 0, nextHistory: 1, image: true, error: 0,
	});
	const lifecycle = await page.evaluate(async () => {
		const { engine, renderer, camera, scene } = window.__showcase.context;
		const registrations = engine.systems.length;
		window.__dispose();
		window.__dispose();
		camera.aspect = -1;
		window.dispatchEvent(new Event('resize'));
		const stopped = !engine.running && engine.systems.length === 0;
		const detached = !renderer.domElement.isConnected && scene.children.length === 0 &&
			camera.aspect === -1 && window.__ready === false && window.__showcase === undefined &&
			!document.querySelector('#api-explorer, #ui-panel section');
		const { mountShowcase } = await import('/examples/forge-showcase.js');
		const app = await mountShowcase();
		app.context.engine.stop();
		const remounted = window.__ready && app.zones.length === 6 &&
			app.context.engine.systems.length === registrations &&
			document.querySelectorAll('canvas').length === 1 &&
			document.querySelectorAll('#api-explorer').length === 1;
		window.__dispose();
		return { stopped, detached, remounted };
	});
	assert.deepEqual(lifecycle, { stopped: true, detached: true, remounted: true });
	assert.deepEqual(errors, []);
	// Обычный вход без shot/api тоже должен собрать весь мир и сохранить ходьбу.
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto(origin + '/');
	await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 });
	await page.waitForFunction(() => window.__dbg.world.streamer.chunks.size > 8, null, { timeout: 120000 });
	assert.equal(await page.evaluate(() => window.__showcase.context.ctl.gravity), 14);
	await page.evaluate(() => { window.__dbg.engine.stop(); window.__dbg.engine.frame(1 / 60); });
	await page.screenshot({ path: `${out}/overview.png`, timeout: screenshotTimeout });
	assert.equal(await page.evaluate(() => window.__showcase.context.renderer.getContext().getError()), 0);
	// Playwright disables BFCache by default. Exercise both browser transition paths explicitly.
	const restored = await page.evaluate(() => {
		const app = window.__showcase;
		window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
		window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
		return window.__ready && window.__showcase === app && document.querySelectorAll('canvas').length === 1;
	});
	assert.equal(restored, true);
	await page.keyboard.press('Digit2');
	assert.equal(await page.evaluate(() => window.__currentZone), 'core');
	await page.evaluate(() => { window.__showcase.show('WaterSurface', true); window.__dbg.engine.frame(1 / 60); });
	assert.equal(await page.evaluate(() => window.__currentZone), 'lab');
	await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false })));
	assert.equal(await page.locator('canvas').count(), 0);
	assert.deepEqual(errors, []);

	// Fail a real zone midway through build(), after water, controls, and a system were added.
	const fault = 'injected lab build failure';
	const rollbackPage = await browser.newPage();
	const rollbackErrors = [];
	rollbackPage.on('pageerror', e => rollbackErrors.push(e.message));
	rollbackPage.on('console', m => {
		if ((m.type() === 'error' || m.type() === 'warning') && !m.text().includes(fault)) {
			rollbackErrors.push(m.text());
		}
	});
	await rollbackPage.route(url => url.pathname.endsWith('/zones/lab.js') && url.search === '', route => route.fulfill({
		contentType: 'text/javascript',
		body: `
import { build as buildLab, meta } from './lab.js?original';
export { meta };
export function build(ctx) {
	const n = ctx.engine.systems.length;
	return buildLab({ ...ctx, registerButton(el, action) {
		ctx.registerButton(el, action);
		if (el.dataset.action !== 'refraction') return;
		const group = ctx.scene.getObjectByName('api-laboratory');
		const water = group.children.find(object => object instanceof ctx.TF.WaterSurface);
		let released = false;
		water.geometry.addEventListener('dispose', () => { released = true; });
		const before = water.uniforms.uRefractionStrength.value;
		window.verifyRollback = () => {
			el.click();
			return {
				released,
				detached: group.parent === null && !document.querySelector('[data-section="lab"]'),
				noSystem: ctx.engine.systems.length === n,
				noRefraction: !ctx.post._refractionSurfaces.has(water),
				noListener: water.uniforms.uRefractionStrength.value === before
			};
		};
		throw new Error(${JSON.stringify(fault)});
	} });
}`
	}));
	await rollbackPage.goto(origin + '/examples/forge-showcase.html?shot=1');
	await rollbackPage.waitForFunction(() => window.__showcase, null, { timeout: 120000 });
	const failedZone = await rollbackPage.evaluate(() => {
		const app = window.__showcase;
		app.context.engine.stop();
		return { ...window.verifyRollback(), ready: window.__ready, zones: app.zones.length, errors: app.errors };
	});
	assert.deepEqual(failedZone, {
		released: true, detached: true, noSystem: true, noRefraction: true, noListener: true,
		ready: false, zones: 5, errors: [{ zone: 'lab', message: fault }]
	});
	// No restored frame must mean no automatic resume. Reuse the broken-zone
	// page so a recovery error cannot mask diagnostics from the normal scene.
	const failure = 'injected restored frame failure';
	const retry = rollbackPage.getByRole('dialog', { name: 'Восстановление WebGL' });
	await rollbackPage.evaluate(() => {
		const { engine, renderer } = window.__showcase.context;
		engine.start();
		const ext = renderer.getContext().getExtension('WEBGL_lose_context');
		window.restoreGraphics = () => ext.restoreContext();
		ext.loseContext();
	});
	await retry.waitFor();
	const expected = rollbackPage.waitForEvent('console', message => message.type() === 'error' && message.text().includes(failure));
	await rollbackPage.evaluate(failure => {
		window.__showcase.context.post.scenePassHook = () => { throw new Error(failure); };
		window.restoreGraphics();
	}, failure);
	const diagnostic = await expected;
	assert.match(await retry.textContent(), /Не удалось восстановить изображение/);
	assert.equal(await retry.getByRole('button', { name: /Перезапустить/ }).isVisible(), true);
	assert.equal(await rollbackPage.evaluate(() => window.__dbg.engine.running), false);
	await rollbackPage.evaluate(() => window.__dispose());
	assert.equal(await retry.count(), 0);
	assert.deepEqual(rollbackErrors, [diagnostic.text()]);
	await rollbackPage.close();
	console.log('Showcase WebGL OK:', result, `screenshots: ${out}`);
} catch (error) {
	console.error('Showcase browser errors:', [...new Set(errors)]);
	throw error;
} finally {
	if (browser) await browser.close();
	await new Promise(resolve => server.close(resolve));
}
