import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';

const output = '/tmp/threeforge-last-signal';
await mkdir(output, { recursive: true });
const server = createDevServer(fileURLToPath(new URL('../../..', import.meta.url)));
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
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
	const slot = id => page.locator('#slots input[value="' + id + '"]');
	const menu = page.locator('#saves');
	const saveStatus = page.locator('#save-status');
	const file = text => page.locator('#save-file').setInputFiles({
		name: 'progress.json', mimeType: 'application/json', buffer: Buffer.from(text),
	});
	async function saveAt(id) {
		const before = await snapshot();
		await page.keyboard.press('Escape');
		await page.locator('#pause-saves').click();
		await slot(id).check();
		await page.locator('#save').click();
		await saveStatus.filter({ hasText: 'Сохранено в слоте 0' + id + '.' }).waitFor();
		return before;
	}
	async function checkRestored(before) {
		await menu.waitFor({ state: 'hidden' });
		const after = await snapshot();
		for (const key of ['screen', 'feet', 'yaw', 'pitch', 'phase', 'route', 'mark', 'journal', 'target',
			'detourReached', 'mood', 'weather', 'gateGround']) {
			assert.deepEqual(after[key], before[key], key);
		}
		assert.ok(after.loaded, 'Рельеф под игроком готов к первому кадру');
		assert.ok(after.chunks >= 49, 'При загрузке готовы три кольца вокруг игрока');
		assert.equal(after.radio, false, 'Не воспроизводим старые реплики');
		assert.equal(after.audio, 'running');
	}
	async function reloadAt(id, before) {
		await page.reload();
		await page.waitForFunction(() => window.__ready || !document.querySelector('#fatal').hidden);
		assert.equal((await snapshot()).screen, 'intro');
		await page.locator('#intro-saves').click();
		await slot(id).check();
		await page.locator('#load').click();
		await checkRestored(before);
	}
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
	const storeTest = await page.evaluate(async () => {
		const { SaveStore } = await import('threeforge');
		const options = { game: 'save-check', validate: state => Number.isInteger(state.id) };
		const store = new SaveStore(options);
		const other = new SaveStore({ game: 'other' });
		const fails = promise => promise.then(() => false, () => true);
		const state = { id: 1 };
		const first = store.save('a', state);
		state.id = 2;
		await Promise.all([first, store.save('b', state), other.save('a', state)]);
		const invalid = await fails(store.save('a', {}));
		const version = await fails(new SaveStore({ ...options, version: 2 }).load('a'));
		const writes = await Promise.allSettled([3, 4].map(id =>
			new SaveStore(options).save('contested', { id }, { overwrite: false })));
		const winner = writes.findIndex(item => item.status === 'fulfilled');
		const conflict = writes[1 - winner]?.reason?.name;
		const intact = (await store.load('contested')).id === winner + 3;
		await store.remove('contested');
		const put = IDBObjectStore.prototype.put;
		let aborted;
		try {
			// A request can succeed and the transaction still be rolled back.
			IDBObjectStore.prototype.put = function (...args) {
				const request = put.apply(this, args);
				request.onsuccess = () => this.transaction.abort();
				return request;
			};
			aborted = await fails(store.save('a', state));
		} finally { IDBObjectStore.prototype.put = put; }
		const restored = await new SaveStore(options).load('a');
		await store.remove('a');
		return { invalid, version, conflict, intact, aborted, restored, keys: await store.list(), removed: await store.load('a'),
			unchanged: await other.load('a') };
	});
	assert.deepEqual(storeTest, { invalid: true, version: true, conflict: 'ConstraintError', intact: true, aborted: true, restored: { id: 1 },
		keys: ['b'], removed: null, unchanged: { id: 2 } });
	await frame(.4, false);
	await capture('01-cordon');
	await page.locator('#start').click();
	await frame(.2, false); // Капсула встаёт на склон после начального телепорта.
	await page.locator('#pause-button').click();
	await page.locator('#quality').selectOption('low');
	assert.equal((await snapshot()).reflections, false);
	await page.locator('#quality').selectOption('high');
	assert.equal((await snapshot()).reflections, true);
	const stationary = (await snapshot()).feet;
	await page.keyboard.down('KeyW');
	await page.locator('#resume').click();
	await frame(.4, false);
	await page.keyboard.up('KeyW');
	const resumed = (await snapshot()).feet;
	assert.ok(Math.hypot(resumed[0] - stationary[0], resumed[2] - stationary[2]) < 1e-5,
		'Клавиши из меню не переносятся в игру: ' + JSON.stringify({ stationary, resumed }));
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
	const clear = await saveAt(1);
	await page.screenshot({ path: `${output}/08-saves.png` });
	const download = page.waitForEvent('download');
	await page.locator('#export-save').click();
	const exported = JSON.parse(await readFile(await (await download).path(), 'utf8'));
	assert.equal(exported.version, 1);
	assert.deepEqual(exported.state.journal, ['start', 'gauge', 'clear']);
	// После открытия меню другой экземпляр игры успел занять свободный слот.
	await slot(2).check();
	await page.evaluate(async () => {
		const { SaveStore } = await import('threeforge');
		await new SaveStore({ game: 'last-signal', version: 2 }).save('2', { id: 'later' });
	});
	await page.locator('#save').click();
	await saveStatus.filter({ hasText: /уже занят/ }).waitFor();
	assert.deepEqual(await page.evaluate(async () => {
		const { SaveStore } = await import('threeforge');
		const newer = new SaveStore({ game: 'last-signal', version: 2 });
		const saved = await newer.load('2');
		await newer.remove('2');
		return saved;
	}), { id: 'later' });
	const paused = await snapshot();
	await file(' '.repeat(65537));
	await saveStatus.filter({ hasText: /64 КиБ/ }).waitFor();
	for (const bad of ['{', JSON.stringify({ ...exported, version: 999 }),
		JSON.stringify({ ...exported, state: { ...exported.state, route: 'detour' } })]) {
		await file(bad);
		await saveStatus.filter({ hasText: /повреждён/ }).waitFor();
		assert.deepEqual(await snapshot(), paused);
	}
	await page.keyboard.press('KeyM');
	assert.equal((await snapshot()).screen, 'pause');
	await page.keyboard.press('Escape');
	await menu.waitFor({ state: 'hidden' });
	assert.equal((await snapshot()).screen, 'pause');
	await page.locator('#resume').click();
	await frame(2.2, false);
	await walk(5, -14.8);
	await reloadAt(1, clear);
	await capture('09-gate-restored');
	await walk(5, -14.8);
	await walk(-6.9, -30.4);
	await use('relay');
	const relay = await saveAt(2);
	await slot(1).check();
	await page.locator('#save').click();
	assert.match(await saveStatus.textContent(), /Заменить/);
	await file(JSON.stringify(exported));
	await checkRestored(clear);
	await page.locator('#pause-button').click();
	await page.locator('#pause-saves').click();
	await slot(2).check();
	await page.locator('#load').click();
	await checkRestored(relay);
	await page.keyboard.press('KeyM');
	assert.equal(await page.locator('#journal-log li').count(), 5);
	await page.keyboard.press('Escape');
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
	const marked = await saveAt(3);
	await reloadAt(3, marked);
	await page.keyboard.press('KeyE');
	assert.deepEqual((await snapshot()).journal, marked.journal);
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
	await page.locator('#pause-saves').click();
	await slot(1).check();
	await page.locator('#load').click();
	await checkRestored(clear);
	// Доступ к файлам работает даже при запрете локального хранилища браузером.
	await page.evaluate(() => {
		Object.defineProperty(window, 'indexedDB', { configurable: true, get() {
			throw new DOMException('Storage denied', 'SecurityError');
		} });
	});
	await page.locator('#pause-button').click();
	await page.locator('#pause-saves').click();
	await saveStatus.filter({ hasText: /недоступны/ }).waitFor();
	assert.equal(await page.locator('#load').isDisabled(), true);
	assert.equal(await page.locator('#export-save').isEnabled(), true);
	await file(JSON.stringify(exported));
	await checkRestored(clear);
	await page.evaluate(() => { window.__lastSignal.dispose(); window.__lastSignal.dispose(); });
	assert.equal(await page.locator('canvas').count(), 0);
	await page.close();

	const mobile = await browser.newPage({ viewport: { width: 390, height: 720 }, isMobile: true, hasTouch: true });
	watch(mobile);
	await mobile.goto(url);
	await mobile.waitForFunction(() => window.__ready);
	await mobile.locator('#intro-saves').tap();
	await mobile.locator('#save-status').filter({ hasText: /Выберите/ }).waitFor();
	assert.ok(await mobile.locator('#saves').evaluate(el => el.scrollWidth <= el.clientWidth));
	await mobile.screenshot({ path: `${output}/10-mobile-saves.png` });
	await mobile.locator('#close-saves').tap();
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
	console.log(`Последний сигнал: оба маршрута после перезагрузки, IndexedDB, JSON, затор, карта, перезапуск, выгрузка и мобильный кадр. ${output}`);
} finally {
	await browser?.close();
	await new Promise(resolve => server.close(resolve));
}
