import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';

const timeout = 60_000;
const server = createDevServer();
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
let browser;
try {
	// Real pointer lock needs a focused Chromium window (Xvfb in CI).
	browser = await chromium.launch({
		headless: false,
		args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox']
	});
	const origin = `http://127.0.0.1:${server.address().port}`;
	for (const warmup of [true, false]) {
		const page = await browser.newPage({ viewport: { width: 800, height: 480 } });
		const errors = [];
		page.on('pageerror', error => errors.push(error.message));
		await page.goto(`${origin}/examples/forge-showcase.html?zone=lab&startupHold=1&${warmup ? 'shadow=low' : 'warmup=0'}`, { timeout });
		await page.waitForFunction(() => window.__ready, null, { timeout });
		const initial = await page.evaluate(() => {
			const { startup, context } = window.__showcase;
			const { engine, renderer, rig, post, world, lights } = context;
			const gl = renderer.getContext();
			const validTexture = texture => gl.isTexture(renderer.properties.get(texture).__webglTexture);
			return {
				warmup: startup.warmup, stages: startup.stages, readyMs: startup.readyMs, readyAt: startup.readyAt,
				frames: engine.frames, simTime: engine.simTime, chunks: world.streamer.chunks.size,
				shadowBudget: lights.shadowBudget,
				shadow: !!rig.sun.shadow.map && validTexture(rig.sun.shadow.map.depthTexture),
				pipeline: !!post.sceneRT && validTexture(post.sceneRT.texture)
			};
		});
		assert.equal(initial.warmup, warmup);
		assert.deepEqual(initial.stages.map(stage => stage.name), warmup ? ['scene', 'zones', 'terrain', 'render'] : ['scene', 'zones', 'terrain']);
		assert.ok(initial.readyAt >= initial.readyMs && initial.readyMs >= initial.stages.at(-1).elapsedMs);
		assert.ok(initial.chunks > 0);
		assert.deepEqual([initial.frames, initial.simTime, initial.shadow, initial.pipeline], [0, 0, warmup, warmup]);
		if (warmup) assert.ok(initial.shadowBudget > 0, 'Пресет Low должен ограничивать обновление теней до начала игры');

		await page.keyboard.down('KeyW');
		await page.keyboard.press('Digit2');
		if (warmup) {
			await page.evaluate(() => {
				const extension = window.__showcase.context.renderer.getContext().getExtension('WEBGL_lose_context');
				window.restoreGraphics = () => { extension.restoreContext(); delete window.restoreGraphics; };
				extension.loseContext();
			});
			await page.getByRole('dialog', { name: 'Восстановление WebGL' }).waitFor({ timeout });
			assert.equal(await page.evaluate(() => window.__showcase.startup.beginGameplay()), false);
			await page.evaluate(() => window.restoreGraphics());
			await page.waitForFunction(() => window.__ready, null, { timeout });
		}

		const joined = await page.evaluate(() => {
			const { startup, context } = window.__showcase;
			const { ctl, engine, renderer, input, vm } = context;
			const before = [ctl.feet.x, ctl.feet.z];
			const zone = window.__currentZone;
			const gated = !input.enabled && engine.frames === 0 && !engine.running;
			return new Promise(resolve => {
				function inspect() {
					engine.removeEventListener('postrender', inspect);
					engine.stop();
					const gl = renderer.getContext();
					const colors = new Set();
					const pixel = new Uint8Array(4);
					for (const x of [0.2, 0.5, 0.8]) for (const y of [0.2, 0.5, 0.8]) {
						gl.readPixels(gl.drawingBufferWidth * x, gl.drawingBufferHeight * y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
						colors.add(`${pixel[0]},${pixel[1]},${pixel[2]}`);
					}
					resolve({
						zone, gated, enabled: input.enabled, held: input.isKeyDown('KeyW'), viewmodel: vm.visible,
						before, after: [ctl.feet.x, ctl.feet.z], colors: colors.size, error: gl.getError()
					});
				}
				engine.addEventListener('postrender', inspect);
				if (!startup.beginGameplay()) throw new Error('Вход в игру не состоялся');
			});
		});
		assert.equal(joined.zone, 'lab');
		assert.equal(joined.gated, true);
		assert.equal(joined.enabled, true);
		assert.equal(joined.held, false, 'Удерживаемая до готовности клавиша не должна попадать в игру');
		assert.equal(joined.viewmodel, false, 'До захвата мыши руки не должны быть видны');
		assert.deepEqual(joined.after, joined.before, 'Ввод до готовности не должен двигать игрока');
		assert.ok(joined.colors > 2, 'Первый игровой кадр должен содержать изображение мира');
		assert.equal(joined.error, 0);
		assert.equal(await page.locator('#startup').isVisible(), false);
		if (warmup) {
			const preset = page.locator('[data-section="shadows"]').getByRole('button', { name: 'Low', exact: true });
			assert.equal(await preset.getAttribute('aria-pressed', { timeout }), 'true');
			if (process.env.SHOWCASE_JOIN_IMAGE) await page.screenshot({ path: process.env.SHOWCASE_JOIN_IMAGE, timeout: 120_000 });
		}
		await page.keyboard.up('KeyW');
		await page.locator('canvas').click({ timeout });
		await page.waitForFunction(() => {
			const { renderer, input } = window.__showcase.context;
			return document.pointerLockElement === renderer.domElement && input.pointerLocked;
		}, null, { timeout });
		await page.keyboard.down('KeyW');
		const locked = await page.evaluate(() => {
			const { engine, ctl, renderer, vm } = window.__showcase.context;
			let drawn = false;
			vm.root.traverse(object => {
				if (object.isMesh) object.onAfterRender = () => { drawn = true; };
			});
			engine.frame(1 / 60);
			return { feet: [ctl.feet.x, ctl.feet.z], visible: vm.visible, drawn, error: renderer.getContext().getError() };
		});
		await page.keyboard.up('KeyW');
		assert.notDeepEqual(locked.feet, joined.after);
		assert.equal(locked.visible, true);
		assert.equal(locked.drawn, true, 'После захвата мыши руки должны отрисоваться в игровом кадре');
		assert.equal(locked.error, 0);
		assert.deepEqual(errors, []);
		await page.close();
	}
	console.log('Showcase: подготовка WebGL, восстановление до входа, первый кадр и вьюмодель после захвата мыши проверены');
} finally {
	await browser?.close();
	await new Promise(resolve => server.close(resolve));
}
