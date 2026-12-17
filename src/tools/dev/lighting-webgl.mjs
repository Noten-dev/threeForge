/** WebGL: PostPipeline parity, light slot transitions and dynamic cascade shadows. */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const out = process.env.LIGHTING_OUTPUT || '/tmp/threeforge-lighting';
await mkdir(out, { recursive: true });
const server = createDevServer(root);
await new Promise((resolve, reject) => {
	server.once('error', reject);
	server.listen(0, '127.0.0.1', resolve);
});
let browser;
try {
	browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-gl=angle',
		'--use-angle=swiftshader', '--no-sandbox'] });
	const page = await browser.newPage({ viewport: { width: 1000, height: 640 }, deviceScaleFactor: 1 });
	const errors = [];
	page.on('pageerror', e => errors.push(e.message));
	page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
	const origin = `http://127.0.0.1:${server.address().port}`;
	await page.goto(`${origin}/examples/lighting-reference.html`);
	try {
		await page.waitForFunction(() => window.__ready === true);
	} catch (error) {
		throw new Error(`Lighting reference: ${errors.join('\n') || error.message}`);
	}
	const snapshots = [];
	for (const preset of ['day', 'night', 'interior']) {
		const info = await page.evaluate(name => {
			const h = window.__lighting;
			h.selectPreset(name);
			for (let i = 0; i < 5; i++) h.render();
			const times = [];
			for (let i = 0; i < 20; i++) {
				const start = performance.now();
				h.render();
				h.renderer.getContext().finish();
				times.push(performance.now() - start);
			}
			times.sort((a, b) => a - b);
			const gl = h.renderer.getContext();
			const ext = gl.getExtension('WEBGL_debug_renderer_info');
			return { preset: name, renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
				width: 960, height: 480, dpr: 1, hdr: h.post.hdr,
				calls: h.renderer.info.render.calls, triangles: h.renderer.info.render.triangles,
				frameWithFinishMs: { samples: times.length, mean: times.reduce((a, b) => a + b, 0) / times.length,
					p95: times[Math.ceil(times.length * 0.95) - 1], max: times.at(-1) } };
		}, preset);
		await page.locator('canvas').screenshot({ path: path.join(out, `${preset}.png`) });
		snapshots.push(info);
	}
	const results = await page.evaluate(() => {
		const { THREE: T, PostPipeline, renderer } = window.__lighting;
		renderer.setSize(32, 32);
		const scene = new T.Scene();
		const camera = new T.PerspectiveCamera(45, 1, 0.1, 10);
		camera.position.z = 2;
		const material = new T.MeshBasicMaterial({ color: new T.Color(0.18, 0.27, 0.42) });
		const geometry = new T.PlaneGeometry(20, 20);
		const mesh = new T.Mesh(geometry, material);
		scene.add(mesh);
		const texture = new T.DataTexture(new Uint8Array([128, 96, 48, 255]), 1, 1);
		texture.colorSpace = T.SRGBColorSpace;
		texture.needsUpdate = true;
		const textured = new T.MeshBasicMaterial({ map: texture });
		const emissive = new T.MeshStandardMaterial({ color: 0, emissive: new T.Color(0.8, 0.3, 0.1), emissiveIntensity: 3 });
		const gl = renderer.getContext();
		function pixel(x = 16, y = 16) {
			const data = new Uint8Array(4);
			gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, data);
			return Array.from(data.slice(0, 3));
		}
		const failures = [];
		let checks = 0;
		function compare(label, actual, expected, tolerance = 3) {
			checks++;
			if (actual.some((v, i) => Math.abs(v - expected[i]) > tolerance)) failures.push({ label, actual, expected });
		}
		for (const hdr of [true, false]) {
			mesh.material = material;
			const post = new PostPipeline({ renderer, scene, camera, hdr, ao: { enabled: false }, fxaa: false,
				taa: { velocityPass: false, sharpen: 0 } });
			if (hdr && !post.hdr) throw new Error('HDR недоступен: матрица не выполнена');
			for (const space of [T.SRGBColorSpace, T.LinearSRGBColorSpace]) {
				renderer.outputColorSpace = space;
				for (const tone of [0, 1, 2, 3, 4, 6, 7]) for (const exposure of [0.5, 1, 2]) {
					renderer.toneMapping = tone;
					renderer.toneMappingExposure = exposure;
					renderer.setRenderTarget(null);
					renderer.render(scene, camera);
					const expected = pixel();
					for (const aa of ['none', 'fxaa', 'taa']) {
						post.fxaa = aa === 'fxaa';
						post.setTAA({ enabled: aa === 'taa' });
						post.resetHistory();
						post.render();
						compare(`hdr=${hdr} ${space} tone=${tone} exposure=${exposure} ${aa}`, pixel(), expected);
					}
				}
			}
			// Цветовая текстура декодируется один раз; HDR сохраняет emissive > 1 до tone mapping.
			for (const [name, fixture] of [['srgb-texture', textured], ...(hdr ? [['hdr-emissive', emissive]] : [])]) {
				mesh.material = fixture;
				for (const tone of [T.ReinhardToneMapping, T.ACESFilmicToneMapping]) for (const exposure of [0.5, 1, 2]) {
					renderer.toneMapping = tone;
					renderer.toneMappingExposure = exposure;
					renderer.setRenderTarget(null);
					renderer.render(scene, camera);
					const expected = pixel();
					for (const aa of ['none', 'fxaa', 'taa']) {
						post.fxaa = aa === 'fxaa';
						post.setTAA({ enabled: aa === 'taa' });
						post.resetHistory();
						post.render();
						compare(`${name} hdr=${hdr} tone=${tone} exposure=${exposure} ${aa}`, pixel(), expected);
					}
				}
			}
			mesh.material = material;
			// Одинаковая цветокоррекция во всех маршрутах, включая отсутствие AA.
			renderer.outputColorSpace = T.SRGBColorSpace;
			renderer.toneMapping = T.NoToneMapping;
			post.setGrade({ tint: new T.Color(0.5, 0.75, 1), saturation: 0 });
			const y = 0.18 * 0.2126 + 0.27 * 0.7152 + 0.42 * 0.0722;
			const expected = new T.Color(y * 0.5, y * 0.75, y).convertLinearToSRGB().toArray().map(v => Math.round(v * 255));
			for (const aa of ['none', 'fxaa', 'taa', 'rays']) {
				post.fxaa = aa === 'fxaa';
				post.setTAA({ enabled: aa === 'taa' });
				post.setGodRays(aa === 'rays');
				post.raysOptions.strength = 0;
				post.resetHistory();
				post.render();
				compare(`grade hdr=${hdr} ${aa}`, pixel(), expected);
			}
			post.setGodRays(false);
			post.setGrade({ tint: new T.Color(1, 1, 1), saturation: 1, vignette: 0.6 });
			const factor = 1 - 0.6 * 2.2 * 2 * (4.5 / 32 - 0.5) ** 2;
			const vignette = material.color.clone().multiplyScalar(factor).convertLinearToSRGB().toArray().map(v => Math.round(v * 255));
			for (const aa of ['none', 'fxaa', 'taa']) {
				post.fxaa = aa === 'fxaa';
				post.setTAA({ enabled: aa === 'taa' });
				post.resetHistory();
				post.render();
				compare(`vignette hdr=${hdr} ${aa}`, pixel(4, 4), vignette);
			}
			post.setGrade({ vignette: 0 });
			post.fxaa = false;
			post.setTAA({ enabled: false });
			post.render();
			compare(`neutral grade restored hdr=${hdr}`, pixel(), material.color.clone().convertLinearToSRGB().toArray().map(v => Math.round(v * 255)));
			post.dispose();
		}
		geometry.dispose();
		material.dispose();
		textured.dispose();
		emissive.dispose();
		texture.dispose();
		return { checks, failures };
	});
	const environment = await page.evaluate(async () => {
		const { runEnvironmentRegressions } = await import('/src/tools/dev/environment-webgl-fixture.js');
		return runEnvironmentRegressions(window.__lighting.renderer);
	});
	const { images, ...shadows } = await page.evaluate(async () => {
		const { runShadowRegressions } = await import('/src/tools/dev/shadow-webgl-fixture.js');
		return runShadowRegressions(window.__lighting.renderer);
	});
	for (const [name, data] of Object.entries(images)) {
		await writeFile(path.join(out, `${name}.png`), Buffer.from(data.slice('data:image/png;base64,'.length), 'base64'));
	}
	await writeFile(path.join(out, 'report.json'), JSON.stringify({ browser: browser.version(), three: 'r186',
		warmupFrames: 5, snapshots, ...results, shadows, environment, errors }, null, 2));
	console.log(`WebGL lighting: ${results.checks} post, ${shadows.checks} shadow, ${environment.checks} IBL checks; ` +
		`budget=1: max wait ${Math.max(...shadows.budget.map(frame => frame.shadowWaitFrames))} frames; ` +
		`${results.failures.length + shadows.failures.length + environment.failures.length} failures; ${out}`);
	assert.deepEqual(errors, [], 'Ошибки WebGL/страницы');
	assert.deepEqual(results.failures, [], 'Несовпадение прямого рендера и постобработки');
	assert.deepEqual(shadows.failures, [], 'Регрессии слотов света и каскадных теней');
	assert.deepEqual(environment.failures, [], 'Регрессии освещения окружением');
} finally {
	if (browser) await browser.close();
	await new Promise(resolve => server.close(resolve));
}
