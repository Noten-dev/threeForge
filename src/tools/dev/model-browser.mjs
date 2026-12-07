import { posix } from 'node:path';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';

const pagePath = '/model-preview.html';
const html = `<!doctype html><link rel="icon" href="data:,"><script type="importmap">
{"imports":{"three":"/node_modules/three/build/three.module.js","three/addons/":"/node_modules/three/examples/jsm/"}}
</script>`;

export async function withModelPage(input, action, { webgl = false, imports = input.kind === 'gltf' ? [input] : [] } = {}) {
	const args = webgl ? ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'] : [];
	const browser = await chromium.launch({ args });
	let server;
	try {
		server = createDevServer();
		await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
		const origin = `http://127.0.0.1:${server.address().port}`;
		const bundles = new Set(imports.map(({ url }) => url.split('/').slice(0, 4).join('/') + '/'));
		const page = await browser.newPage();
		const errors = [];
		page.on('pageerror', error => errors.push(error.message));
		page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
		await page.route(/^https?:/, route => {
			const request = route.request();
			const url = new URL(request.url());
			if (url.origin === origin) {
				if (url.pathname === pagePath && request.isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body: html });
				if (request.resourceType() === 'script' && (url.pathname === '/src/threeForge.js'
					|| /^\/src\/tools\/dev\/model-(scene|preview-render)\.js$/.test(url.pathname)
					|| url.pathname.startsWith('/node_modules/three/'))) return route.continue();
				if (bundles.size) {
					let path;
					try { path = decodeURIComponent(url.pathname); }
					catch { return route.abort(); }
					const normalized = posix.normalize(path);
					for (const bundle of bundles) if (normalized.startsWith(bundle)) return route.continue();
				}
			}
			return route.abort();
		});
		await page.goto(origin + pagePath);
		const result = await action(page);
		if (errors.length) throw new Error(errors.join('\n'));
		return result;
	} finally {
		try { await browser.close(); }
		finally { if (server?.listening) await new Promise(resolve => server.close(resolve)); }
	}
}
