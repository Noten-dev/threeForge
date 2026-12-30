/** Браузерная проверка игрового демо: сундук → ключ → рычаг → ворота → победа. */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';

const server = createDevServer(fileURLToPath(new URL('../../..', import.meta.url)));
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
	browser = await chromium.launch({ executablePath: process.env.TF_CHROME || undefined,
		headless: true, args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
	const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
	page.setDefaultTimeout(30000);
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
	const base = `http://127.0.0.1:${server.address().port}`;

	await page.goto(`${base}/examples/gameplay-systems.html`);
	await page.waitForFunction(() => window.__ready === true);
	await page.mouse.click(480, 320);

	async function interactAt(x, z, pitch, label, objective) {
		await page.evaluate(({ x, z, pitch }) => {
			const game = window.__gameplay;
			game.player.teleport(x, 0, z);
			game.player.yaw = 0;
			game.player.pitch = pitch;
		}, { x, z, pitch });
		await page.waitForFunction(label => window.__gameplay.interactions.current?.label === label, label);
		await page.keyboard.down('KeyE');
		try {
			await page.waitForFunction(id => window.__gameplay.objectives.isComplete(id), objective);
		} finally {
			await page.keyboard.up('KeyE');
		}
	}

	await interactAt(-2.4, -1.2, -0.53, 'Открыть сундук', 'find-key');
	let state = await page.evaluate(() => {
		const game = window.__gameplay;
		return {
			inventory: game.inventory.list(),
			findKey: game.objectives.isComplete('find-key'),
			focus: game.interactions.current?.label ?? null
		};
	});
	assert.deepEqual(state.inventory, [{ item: 'key', count: 1 }], 'сундук выдаёт ключ');
	assert.equal(state.findKey, true, 'цель find-key завершена');
	assert.equal(state.focus, 'Открыть сундук');

	await interactAt(2.4, -1.2, -0.53, 'Потянуть рычаг', 'open-gate');
	await page.waitForFunction(() => window.__gameplay.gate.position.y === 4.2);
	state = await page.evaluate(() => {
		const game = window.__gameplay;
		return {
			gateY: game.gate.position.y,
			openGate: game.objectives.isComplete('open-gate'),
			gl: game.engine.renderer.getContext().getError()
		};
	});
	assert.equal(state.openGate, true, 'цель open-gate завершена');
	assert.equal(state.gateY, 4.2, 'твин поднимает ворота');
	assert.equal(state.gl, 0, 'нет GL errors');

	await page.evaluate(() => window.__gameplay.player.teleport(0, 0, -6));
	await page.waitForFunction(() => window.__gameplay.objectives.allComplete(), null, { timeout: 5000 });
	state = await page.evaluate(() => ({
		allComplete: window.__gameplay.objectives.allComplete(),
		escape: window.__gameplay.objectives.isComplete('escape')
	}));
	assert.equal(state.escape, true, 'триггер за воротами завершает escape');
	assert.equal(state.allComplete, true, 'все цели выполнены');
	assert.deepEqual(errors, [], 'нет ошибок страницы или консоли');
	console.log('Gameplay WebGL: сундук, ключ, рычаг, твин ворот, триггер победы OK');
} finally {
	await browser?.close();
	await new Promise(resolve => server.close(resolve));
}
