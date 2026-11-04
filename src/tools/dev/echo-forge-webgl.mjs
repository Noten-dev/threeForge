/** Изолированный Chromium: игра до победы и три атмосферы. */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';
const output = '/tmp/threeforge-echo-forge';
await mkdir(output, { recursive: true });
const server = createDevServer(fileURLToPath(new URL('../../..', import.meta.url)));
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
	browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox'] });
	const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
	page.setDefaultTimeout(60000);
	const errors = [];
	page.on('pageerror', e => errors.push(e.message));
	page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
	const base = `http://127.0.0.1:${server.address().port}`;
	if (!process.argv.includes('--studio')) {
		await page.goto(`${base}/examples/echo-forge.html?test=1`);
		await page.waitForFunction(() => window.__ready && window.__echoForge.snapshot().chunks > 10);
		await page.screenshot({ path: `${output}/menu.png` });
		await page.locator('#start').click();
		await page.keyboard.down('w');
		await page.waitForFunction(() => window.__echoForge.snapshot().position[2] < 15);
		await page.keyboard.up('w');
		await page.keyboard.press('m');
		await page.waitForFunction(() => window.__echoForge.snapshot().phase === 'map');
		await page.locator('#close-map').click();
		await page.waitForFunction(() => window.__echoForge.snapshot().phase === 'playing');
		await page.evaluate(() => window.__echoForge.engine.stop());
		await page.screenshot({ path: `${output}/playing.png` });
		const completed = await page.evaluate(async () => {
			const g = window.__echoForge;
			g.engine.stop();
			const render = g.engine.renderOverride;
			g.engine.renderOverride = () => {};
			const step = (n = 1) => { for (let j = 0; j < n; j++) g.engine.frame(0.1); };
			const runes = (await import('/examples/echo-forge/state.js')).RUNES;
			const checkpoints = [];
			for (let i = 0; i < runes.length; i++) {
				const r = runes[i]; g.teleport(r.x, r.z + 10); step();
				if (g.getRun().active !== i) throw new Error('Не начался бой ' + i);
				for (const enemy of [...g.enemies]) {
					for (let hit = 0; hit < 3; hit++) {
						g.teleport(enemy.body.position.x, enemy.body.position.z + 3);
						const dx = enemy.body.position.x - g.camera.position.x, dy = enemy.body.position.y - g.camera.position.y, dz = enemy.body.position.z - g.camera.position.z;
						g.ctl.yaw = Math.atan2(-dx, -dz); g.ctl.pitch = Math.atan2(dy, Math.hypot(dx, dz)); g.ctl.update(0);
						if (!g.attack(i % 2 === 1)) throw new Error('Удар не сработал: ' + JSON.stringify(g.snapshot()));
						step(6);
					}
					if (enemy.hp > 0) throw new Error('Страж не получил урон ' + i);
				}
				g.teleport(r.x, r.z + 2);
				if (!g.interact()) throw new Error('Не выдана руна ' + i);
				checkpoints.push(g.snapshot().claimed.length);
			}
			g.teleport(25, 20); const before = g.world.groundHeight(25, 20);
			if (!g.pulse()) throw new Error('Импульс недоступен');
			const crater = g.world.groundHeight(25, 20) < before;
			g.teleport(0, 3);
			if (!g.interact()) throw new Error('Не наступила победа');
			g.engine.renderOverride = render; g.engine.frame(0.016);
			return { checkpoints, crater, phase: g.snapshot().phase, kills: g.snapshot().kills, gl: g.renderer.getContext().getError() };
		});
		assert.deepEqual(completed.checkpoints, [1, 2, 3, 4, 5]);
		assert.equal(completed.kills, 15); assert.equal(completed.crater, true); assert.equal(completed.phase, 'won');
		assert.equal(completed.gl, 0, 'Вода и тени без GL errors');
		await page.screenshot({ path: `${output}/victory.png` });
		await page.reload(); await page.waitForFunction(() => window.__ready);
		assert.equal(await page.evaluate(() => window.__echoForge.snapshot().claimed.length), 5);
		await page.locator('#settings').evaluate(el => el.open = true);
		for (const quality of ['low', 'high', 'balanced']) await page.locator('#quality').selectOption(quality);
		for (const aa of ['taa', 'fxaa']) await page.locator('#aa').selectOption(aa);
		for (const clouds of ['lowpoly', 'procedural']) await page.locator('#clouds').selectOption(clouds);
		await page.locator('#debug').check(); await page.screenshot({ path: `${output}/debug.png` }); await page.locator('#debug').uncheck();
		console.log('Игра: ввод, карта, 15 стражей, 5 рун, кратер, победа, сохранение, настройки OK');
	}
	await page.goto(`${base}/examples/atmosphere-studio.html`);
	await page.waitForFunction(() => window.__ready);
	// UI выставляет цель; движок прогоняется детерминированно без ожидания секунд.
	async function advance(seconds) {
		return page.evaluate(seconds => {
			const g = window.__atmosphere; g.engine.stop();
			const render = g.engine.renderOverride; g.engine.renderOverride = () => {};
			for (let i = 0; i < Math.ceil(seconds / 0.1); i++) g.engine.frame(0.1);
			g.engine.renderOverride = render; g.engine.frame(0.016);
			return { gl: g.renderer.getContext().getError(), state: g.sky.getState() };
		}, seconds);
	}
	for (const name of ['winter-day', 'rose-dusk', 'coral-sunset', 'golden-dawn', 'clear-noon', 'blue-hour', 'starry-night']) {
		await page.locator('#look-to').selectOption(name);
		await page.locator('#apply').click();
		const result = await advance(4.1);
		assert.equal(result.gl, 0, name);
		await page.screenshot({ path: `${output}/${name}.png` });
	}
	// Blend, ручной цвет, повторная цель посередине перехода.
	await page.locator('#look-from').selectOption('winter-day');
	await page.locator('#look-to').selectOption('rose-dusk');
	await page.locator('#mix').evaluate(el => { el.value = '50'; el.dispatchEvent(new Event('input', { bubbles: true })); });
	await advance(0.5);
	const mixed = await page.evaluate(() => window.__atmosphere.sky.getAtmosphere().time);
	assert.ok(Math.abs(mixed - 14.775) < 0.001);
	await page.locator('summary').filter({ hasText: 'Цвета и свет' }).click();
	await page.locator('#zenith').evaluate(el => { el.value = '#624a86'; el.dispatchEvent(new Event('input', { bubbles: true })); });
	await advance(0.5);
	assert.equal(await page.evaluate(() => window.__atmosphere.sky.getAtmosphere().sunset.zenithColor.getHexString()), '624a86');
	await page.screenshot({ path: `${output}/mixed-custom.png` });
	// Сравнение верхнего неба: сплошной слой и более тёмная гроза.
	const skyLuminance = () => page.evaluate(() => {
		const g = window.__atmosphere, gl = g.renderer.getContext();
		g.engine.frame(0.016);
		const pixels = new Uint8Array(4), values = [];
		for (let x = 0.45; x < 0.95; x += 0.1) for (let y = 0.65; y < 0.95; y += 0.1) {
			gl.readPixels(Math.floor(gl.drawingBufferWidth * x), Math.floor(gl.drawingBufferHeight * y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
			values.push(pixels[0] * 0.2126 + pixels[1] * 0.7152 + pixels[2] * 0.0722);
		}
		return values.reduce((a,b) => a+b,0) / values.length;
	});
	// Высота и расстояние между слоями редактируются без перестройки геометрии.
	assert.equal(await page.evaluate(() => window.__atmosphere.sky.cloudLayers.length), 3);
	await page.locator('#cloud-altitude').evaluate(el => { el.value = '800'; el.dispatchEvent(new Event('input', { bubbles: true })); });
	await advance(0.5);
	await page.locator('#layer-depth').evaluate(el => { el.value = '1.5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
	await advance(0.5);
	assert.deepEqual(await page.evaluate(() => window.__atmosphere.sky.getState().cloudLayers.map(c => c.altitude)), [800, 2000, 4025]);
	await page.screenshot({ path: `${output}/cloud-depth.png` });
	// Даже розовая сумеречная палитра к полуночи должна остыть и потемнеть.
	await page.evaluate(() => window.__atmosphere.selectLook('rose-dusk', 0));
	await advance(1);
	const duskLight = await skyLuminance();
	await page.evaluate(() => window.__atmosphere.sky.setTime(23));
	await advance(12);
	const nightLight = await skyLuminance();
	assert.ok(nightLight < duskLight * 0.25, JSON.stringify({ duskLight, nightLight }));
	const nightColor = await page.evaluate(() => window.__atmosphere.rig.cycle.zenithColor.toArray());
	assert.ok(nightColor[2] > nightColor[0]);
	await page.screenshot({ path: `${output}/deep-night.png` });
	console.log('Layer/night WebGL', { duskLight, nightLight });
	await page.evaluate(() => { const g = window.__atmosphere; g.selectLook('winter-day', 0); g.weather._nextStrike = Infinity; });
	const luminance = {};
	for (const mode of ['rain', 'snow', 'storm', 'clear']) {
		await page.locator(`[data-weather="${mode}"]`).click();
		const result = await advance(45);
		assert.equal(result.gl, 0, mode);
		assert.equal(result.state.clouds.overcast, mode === 'clear' ? 0 : 1);
		luminance[mode] = await skyLuminance();
		await page.screenshot({ path: `${output}/weather-${mode}.png` });
		if (mode === 'storm') {
			// Сравниваем базовые тучи без случайной молнии; саму вспышку проверяем отдельно.
			await page.evaluate(() => { const w = window.__atmosphere.weather; w._strike(); w._updateLightning(0.08, true); });
			assert.ok(await skyLuminance() > luminance.storm, 'молния подсвечивает грозовой слой');
		}
	}
	assert.ok(luminance.storm < luminance.rain * 0.8, JSON.stringify(luminance));
	console.log('Continuous WebGL: 7 настроений, смешивание и ручной цвет; погода', luminance);

	assert.deepEqual(errors, []);
	console.log(`WebGL OK. Кадры: ${output}`);
} finally {
	await browser?.close();
	await new Promise(resolve => server.close(resolve));
}
