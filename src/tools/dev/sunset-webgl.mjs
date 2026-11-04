/** Сравнение штатного заката, палитры по фото и влияния тумана на террейн. */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';

const out = process.env.SUNSET_OUTPUT || '/tmp/threeforge-sunset';
await mkdir(out, { recursive: true });
const server = createDevServer();
await new Promise((resolve, reject) => {
	server.once('error', reject);
	server.listen(0, '127.0.0.1', resolve);
});
let browser;
try {
	browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox'] });
	const page = await browser.newPage({ viewport: { width: 780, height: 1050 }, deviceScaleFactor: 1 });
	const errors = [];
	page.on('pageerror', e => errors.push(e.message));
	page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
	await page.goto(`http://127.0.0.1:${server.address().port}/examples/sunset-terrain.html`);
	await page.waitForFunction(() => window.__ready === true);
	const shots = [];
	for (const [name, options] of [
		['default', { look: 'default', time: 18.05, fogOn: true }],
		['default-clear', { look: 'default', time: 18.05, fogOn: false }],
		['photo', { look: 'photo', time: 18.05, fogOn: false }],
		['photo-fog', { look: 'photo', time: 18.05, fogOn: true }],
		['photo-haze', { look: 'photo', time: 18.05, fogOn: true, fogPreset: 'haze' }],
		['photo-dense', { look: 'photo', time: 18.05, fogOn: true, fogPreset: 'dense' }],
		['photo-direct', { look: 'photo', time: 18.05, fogOn: true, postEnabled: false }],
		['before', { look: 'photo', time: 17.5, fogOn: false }],
		['after', { look: 'photo', time: 18.3, fogOn: false }],
		['night', { look: 'photo', time: 19.5, fogOn: false }]
	]) {
		const state = await page.evaluate(options => window.__sunset.render(options), options);
		assert.equal(state.glError, 0, `WebGL error: ${name}`);
		const colors = await page.evaluate(() => {
			const gl = window.__sunset.renderer.getContext();
			const row = y => {
				const data = new Uint8Array(720 * 4);
				gl.readPixels(0, 959 - y, 720, 1, gl.RGBA, gl.UNSIGNED_BYTE, data);
				const mean = [0, 0, 0];
				for (let x = 0; x < 720; x++) for (let c = 0; c < 3; c++) mean[c] += data[x * 4 + c] / 720;
				return mean;
			};
			return { top: row(100), band: row(800), horizon: row(870) };
		});
		await page.locator('canvas').screenshot({ path: `${out}/${name}.png` });
		shots.push({ name, ...state, colors });
	}
	const normal = shots.find(s => s.name === 'photo-fog');
	const dense = shots.find(s => s.name === 'photo-dense');
	const contrast = colors => Math.hypot(...colors.top.map((v, i) => v - colors.band[i]));
	assert.ok(normal.colors.top[2] > normal.colors.top[0], 'с туманом зенит остаётся синим');
	assert.ok(normal.colors.band[0] > normal.colors.band[2], 'с туманом сохраняется красная полоса');
	assert.ok(normal.colors.horizon[1] > normal.colors.horizon[2], 'сохраняется жёлтый горизонт');
	assert.ok(contrast(dense.colors) < contrast(normal.colors) * 0.3, 'плотный туман действительно гасит контраст неба');
	// Медленный переход через горизонт: нет NaN/невалидных теневых sampler.
	await page.evaluate(() => {
		for (let i = 0; i <= 40; i++) {
			const state = window.__sunset.render({ look: 'photo', time: 17.5 + i * 0.05 });
			if (state.glError !== 0) throw new Error(`WebGL error: ${state.glError}`);
			if (Object.values(state).some(v => typeof v === 'number' && !Number.isFinite(v))) throw new Error('NaN в состоянии заката');
		}
	});
	const wrapMeanError = await page.evaluate(() => {
		const h = window.__sunset;
		h.render({ look: 'photo', time: 18.05 });
		const gl = h.renderer.getContext();
		const read = wind => {
			h.sky().clouds.uniforms.uWindOff.value.set(wind, wind);
			h.post.render();
			const data = new Uint8Array(720 * 960 * 4);
			gl.readPixels(0, 0, 720, 960, gl.RGBA, gl.UNSIGNED_BYTE, data);
			return data;
		};
		const a = read(0), b = read(128);
		let error = 0;
		for (let i = 0; i < a.length; i++) error += Math.abs(a[i] - b[i]);
		return error / a.length;
	});
	assert.ok(wrapMeanError < 1, `дрейф не скачет при wrap ветра: ${wrapMeanError}`);
	await writeFile(`${out}/report.json`, JSON.stringify({ browser: browser.version(), shots, wrapMeanError, errors }, null, 2));
	assert.deepEqual(errors, []);
	console.log(`Sunset WebGL: ${shots.length} снимков + 41 кадр перехода, без ошибок; ${out}`);
} finally {
	if (browser) await browser.close();
	await new Promise(resolve => server.close(resolve));
}
