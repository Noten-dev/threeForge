import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
import { validateModelRecipe } from '../../threeForge.js';
import { readModelInput } from './model-input.mjs';
import { createDevServer } from './serve.mjs';

const usage = 'npm run model:preview -- (recipe.json | --preset rover | --catalog rover@1) --out directory';
let browser, server;
try {
	const args = process.argv.slice(2);
	const outArg = args.at(-1);
	if (args.at(-2) !== '--out' || !outArg || outArg.startsWith('--')) throw new Error('Использование: ' + usage);
	const recipe = await readModelInput(args.slice(0, -2), usage);
	const check = validateModelRecipe(recipe);
	if (!check.ok) throw new Error(check.errors.join('; '));
	const out = resolve(outArg);
	browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox'] });
	server = createDevServer();
	await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
	const page = await browser.newPage();
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
	await page.route('**/model-preview.html', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
		<link rel="icon" href="data:,"><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>` }));
	await page.goto(`http://127.0.0.1:${server.address().port}/model-preview.html`);
	const views = await page.evaluate(async data => {
		const { createModelPreview } = await import('/src/tools/dev/model-preview-render.js');
		window.modelPreview = createModelPreview(data);
		return window.modelPreview.views;
	}, recipe);
	const files = {};
	try {
		for (const view of views) {
			const png = await page.evaluate(key => window.modelPreview.draw(key), view);
			if (errors.length) throw new Error(errors.join('\n'));
			if (png === 'data:,') throw new Error(`Не удалось получить PNG (${view})`);
			files[view] = Buffer.from(png.slice('data:image/png;base64,'.length), 'base64');
		}
	} finally {
		await page.evaluate(() => window.modelPreview.dispose());
	}
	await mkdir(out, { recursive: true });
	const images = {};
	for (const [view, png] of Object.entries(files)) {
		images[view] = join(out, view + '.png');
		await writeFile(images[view], png);
	}
	console.log(JSON.stringify({ ok: true, images }, null, 2));
} catch (error) {
	console.error(JSON.stringify({ ok: false, errors: [error.message] }, null, 2));
	process.exitCode = 1;
} finally {
	try { await browser?.close(); }
	finally { if (server?.listening) await new Promise(resolve => server.close(resolve)); }
}
