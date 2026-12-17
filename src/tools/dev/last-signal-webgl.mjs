import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';

const output = '/tmp/threeforge-last-signal';
await mkdir(output, { recursive: true });
const server = createDevServer(fileURLToPath(new URL('../../..', import.meta.url)));
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/examples/last-signal.html`;
let browser;
try {
	browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox'] });
	const errors = [];
	function watch(page) {
		page.on('pageerror', error => errors.push(error.message));
		page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
		page.setDefaultTimeout(20000);
	}
	const page = await browser.newPage({ viewport: { width: 1024, height: 676 } });
	watch(page);
	await page.goto(url + '?test');
	await page.waitForFunction(() => window.__ready || !document.querySelector('#fatal').hidden);
	assert.equal(await page.locator('#fatal').isVisible(), false, await page.locator('#fatal').textContent());
	const snapshot = () => page.evaluate(() => window.__lastSignal.snapshot());
	const frame = (seconds = 0, draw = true) => page.evaluate(([seconds, draw]) => {
		const game = window.__lastSignal;
		if (seconds) game.frame(1 / 15, Math.ceil(seconds * 15), false);
		if (draw) game.frame(1 / 60, 1);
	}, [seconds, draw]);
	const capture = async name => {
		await frame();
		await page.screenshot({ path: `${output}/${name}.png` });
	};
	async function walk(x, z, tolerance = .66) {
		await page.keyboard.down('KeyW');
		let result;
		try {
			result = await page.evaluate(([x, z, tolerance]) => {
				const game = window.__lastSignal;
				for (let i = 0; i < 215; i++) {
					const { feet } = game.snapshot();
					if (Math.hypot(feet[0] - x, feet[2] - z) < tolerance) return true;
					game.steer(x, z);
					game.frame(1 / 15, 1, false);
				}
				return false;
			}, [x, z, tolerance]);
		} finally { await page.keyboard.up('KeyW'); }
		await frame(.22, false);
		assert.equal(result, true, `нет прохода к [${x}, ${z}]: ${JSON.stringify(await snapshot())}`);
	}
	async function use(site) {
		assert.equal((await snapshot()).target, site, JSON.stringify(await snapshot()));
		await page.keyboard.press('KeyE');
	}
	async function recover() {
		await frame();
		const before = await snapshot();
		const { environment, error } = await page.evaluate(() => {
			const graphics = window.__lastSignal.graphics();
			const gl = document.querySelector('#viewport canvas').getContext('webgl2');
			const ext = gl.getExtension('WEBGL_lose_context');
			if (!ext) throw new Error('WEBGL_lose_context unavailable');
			window.restoreGraphics = () => ext.restoreContext();
			ext.loseContext();
			return graphics;
		});
		assert.equal(error, 0);
		const dialog = page.getByRole('dialog', { name: 'Восстановление WebGL' });
		await dialog.waitFor();
		assert.equal(await page.evaluate(() => window.__ready), false);
		assert.equal(await dialog.getByRole('button', { name: /Перезапустить/ }).isVisible(), true);
		await page.keyboard.press('Escape');
		await page.keyboard.press('KeyM');
		assert.equal(await dialog.isVisible(), true);
		await page.evaluate(() => { window.restoreGraphics(); delete window.restoreGraphics; });
		await page.waitForFunction(() => window.__ready, null, { timeout: 120000 });
		assert.equal(await dialog.count(), 0);
		const { environment: next, ...gpu } = await page.evaluate(() => window.__lastSignal.graphics());
		assert.notEqual(next, environment, 'IBL must be recaptured before the next 3 s interval');
		assert.deepEqual(gpu, { running: false, ibl: true, sun: true, reflection: before.reflections, error: 0 });
		const { chunks, ...after } = await snapshot();
		assert.ok(chunks >= before.chunks);
		delete before.chunks;
		if (before.screen === 'playing') before.screen = 'pause';
		assert.deepEqual(after, before);
	}
	await frame(.4, false);
	await capture('01-cordon');
	await page.locator('#start').click();
	await page.locator('#pause-button').click();
	await page.locator('#quality').selectOption('low');
	assert.equal((await snapshot()).reflections, false);
	await page.locator('#quality').selectOption('high');
	assert.equal((await snapshot()).reflections, true);
	await page.locator('#resume').click();
	assert.equal((await snapshot()).audio, 'running');
	await page.keyboard.press('KeyE');
	assert.equal((await snapshot()).phase, 'gauge');
	await page.locator('#map-button').click();
	assert.equal((await snapshot()).screen, 'map');
	await page.screenshot({ path: `${output}/02-map.png` });
	await page.locator('#close-map').click();
	await walk(0, 12);
	await use('gauge');
	await frame(3.6, false);
	assert.equal((await snapshot()).weather, 'rain');
	await capture('03-rain');
	await walk(4.5, -10.6);
	await use('gate');
	assert.equal((await snapshot()).screen, 'choice');
	await capture('04-choice');
	await recover();
	await page.locator('#choose-clear').click();
	await frame(2.2, false);
	await walk(5, -14.8);
	await walk(-6.9, -30.4);
	await use('relay');
	await walk(6.7, -61.2);
	await use('tower');
	await frame(3, false);
	assert.match(await page.locator('#report').textContent(), /открыт вручную/);
	await capture('05-ending-clear');

	await page.locator('#restart').click();
	assert.equal((await snapshot()).phase, 'gauge');
	assert.equal((await snapshot()).route, null);
	await walk(0, 12);
	await use('gauge');
	await walk(4.5, -10.6);
	await use('gate');
	await page.locator('#choose-detour').click();
	await page.keyboard.down('KeyW');
	try {
		await page.evaluate(() => { const game = window.__lastSignal; game.steer(5, -18); game.frame(1 / 15, 23, false); });
	} finally { await page.keyboard.up('KeyW'); }
	assert.ok((await snapshot()).feet[2] > -13, 'нерасчищенный затор должен удержать капсулу');
	await walk(0, 10);
	await walk(18, 1);
	await walk(19, -19.3);
	await use('mark');
	assert.equal((await snapshot()).mark, true);
	await page.locator('#pause-button').click();
	await page.locator('#quality').selectOption('low');
	await page.locator('#resume').click();
	await recover();
	await page.locator('#quality').selectOption('high');
	await page.locator('#resume').click();
	await walk(12, -34);
	await walk(-6.5, -32);
	await use('relay');
	await walk(6.7, -61.2);
	await use('tower');
	assert.match(await page.locator('#report').textContent(), /восточный обход.*1987/);
	assert.ok((await snapshot()).chunks > 1);
	await frame(3, false);
	await capture('06-ending-detour');
	await page.evaluate(() => { window.__lastSignal.dispose(); window.__lastSignal.dispose(); });
	assert.equal(await page.locator('canvas').count(), 0);
	await page.close();

	const mobile = await browser.newPage({ viewport: { width: 390, height: 720 }, isMobile: true, hasTouch: true });
	watch(mobile);
	await mobile.goto(url);
	await mobile.waitForFunction(() => window.__ready);
	await mobile.locator('#start').tap();
	await mobile.waitForFunction(() => document.querySelector('#objective').textContent.includes('отметку'));
	await mobile.evaluate(() => {
		const gl = document.querySelector('#viewport canvas').getContext('webgl2');
		const ext = gl.getExtension('WEBGL_lose_context');
		window.restoreGraphics = () => ext.restoreContext();
		ext.loseContext();
	});
	await mobile.getByRole('dialog', { name: 'Восстановление WebGL' }).waitFor();
	await mobile.evaluate(() => window.restoreGraphics());
	await mobile.waitForFunction(() => window.__ready, null, { timeout: 120000 });
	await mobile.locator('#resume').tap();
	const forward = mobile.locator('[data-move="KeyW"]');
	const bounds = await forward.boundingBox();
	assert.ok(bounds, 'кнопка ходьбы видна на сенсорном экране');
	const touch = await mobile.context().newCDPSession(mobile);
	await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{
		x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2,
	}] });
	try {
		await mobile.waitForFunction(() => Number.parseInt(document.querySelector('#distance').textContent, 10) < 17);
	} finally { await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
	assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await mobile.screenshot({ path: `${output}/07-mobile.png` });
	assert.deepEqual(errors, []);
	console.log(`Последний сигнал: оба маршрута, затор, карта, перезапуск, выгрузка и мобильный кадр. ${output}`);
} finally {
	await browser?.close();
	await new Promise(resolve => server.close(resolve));
}
