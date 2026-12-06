/** Reproducible browser frame, streaming, and resource-count baseline for Forge Showcase. */
import { cpus } from 'node:os';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--quick')) {
	throw new Error('Usage: npm run perf:showcase -- [--quick]');
}
const quick = args[0] === '--quick';
const config = {
	viewport: { width: 800, height: 450 },
	warmupFrames: quick ? 1 : 3,
	samplesPerZone: quick ? 6 : 24,
	mountCycles: quick ? 2 : 3,
	memorySampleFrames: 1,
	route: [
		{ zone: 'lab', api: 'WaterSurface' },
		{ zone: 'core', api: 'MeshBVH' },
		{ zone: 'weather', api: 'WeatherManager' }
	],
	coldDestination: { x: 1024, z: -1024 }
};

const server = createDevServer();
await new Promise((resolve, reject) => {
	server.once('error', reject);
	server.listen(0, '127.0.0.1', resolve);
});
let browser;
const errors = [];
try {
	browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox'] });
	const page = await browser.newPage({ viewport: config.viewport, deviceScaleFactor: 1 });
	page.on('pageerror', err => errors.push(err.message));
	page.on('console', msg => { if (msg.type() === 'error' || msg.type() === 'warning') errors.push(msg.text()); });
	const origin = `http://127.0.0.1:${server.address().port}`;
	await page.goto(origin + '/examples/forge-showcase.html?shot=1&zone=lab&cam=wide&api=WaterSurface');
	await page.waitForFunction(() => window.__showcase, null, { timeout: 30000 });
	const report = await page.evaluate(async config => {
		const phaseTimeoutMs = 30000;
		const startUrl = location.href;
		const { mountShowcase } = await import('/examples/forge-showcase.js');
		const round = n => Math.round(n * 100) / 100;
		function summarize(values) {
			values.sort((a, b) => a - b);
			const percentile = p => round(values[Math.ceil(values.length * p) - 1]);
			return { p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) };
		}

		function snapshot(renderer) {
			const { geometries, textures } = renderer.info.memory;
			return { geometries, textures };
		}

		// Complete streaming before the normal RAF measurement, without spending a
		// rendered frame per worker dispatch. Material and GPU warmup follows below.
		async function settleTerrain(app, leg) {
			const { engine, world, camera, ctl } = app.context;
			engine.stop();
			if (!app.show(leg.api, true) || window.__currentZone !== leg.zone) {
				throw new Error(`Could not navigate to ${leg.zone}`);
			}
			ctl.update(0); // teleport updates feet; reconcile the streaming camera before pumping.
			const streamer = world.streamer;
			const { x, z } = camera.position;
			const deadline = performance.now() + phaseTimeoutMs;
			while (performance.now() < deadline) {
				streamer.update();
				if (streamer.stats.queued === 0 && streamer.stats.inFlight === 0) {
					const radius = streamer.viewDistance, size = streamer.chunkSize;
					for (let dz = -radius; dz <= radius; dz++) {
						for (let dx = -radius; dx <= radius; dx++) {
							if (!streamer.getChunkAt(x + dx * size, z + dz * size)) {
								throw new Error(`Missing terrain chunk in ${leg.zone}: offset ${dx},${dz}`);
							}
						}
					}
					return;
				}
				await new Promise(resolve => setTimeout(resolve, 0));
			}
			throw new Error(`Terrain did not settle in ${leg.zone}`);
		}

		function frames(app, count) {
			const { engine, renderer } = app.context;
			return new Promise((resolve, reject) => {
				const intervals = [], drawCalls = [], triangles = [];
				let warmup = config.warmupFrames;
				let previous;
				const timer = setTimeout(() => {
					stop();
					reject(new Error(`Frame capture timed out in ${window.__currentZone}`));
				}, phaseTimeoutMs);
				function stop() {
					clearTimeout(timer);
					engine.removeEventListener('postrender', onFrame);
					engine.stop();
				}
				function onFrame() {
					const now = performance.now();
					if (warmup > 0) warmup--;
					else {
						intervals.push(now - previous);
						drawCalls.push(renderer.info.render.calls);
						triangles.push(renderer.info.render.triangles);
						if (intervals.length === count) {
							stop();
							resolve({ samples: count, frameIntervalMs: summarize(intervals),
								drawCalls: summarize(drawCalls), triangles: summarize(triangles) });
						}
					}
					previous = now;
				}
				engine.addEventListener('postrender', onFrame);
				engine.start();
			});
		}

		function coldTeleport(app) {
			const { engine, world, teleport } = app.context;
			const { x, z } = config.coldDestination;
			const streamer = world.streamer;
			if (streamer.getChunkAt(x, z)) throw new Error('Teleport destination is already loaded');
			const { cx, cz } = streamer.chunkIndexAt(x, z);
			return new Promise((resolve, reject) => {
				let firstMeshMs;
				const timer = setTimeout(() => {
					stop();
					reject(new Error('Cold teleport did not reach a frame with the destination chunk'));
				}, phaseTimeoutMs);
				function stop() {
					clearTimeout(timer);
					streamer.removeEventListener('chunkbuilt', onChunk);
					engine.removeEventListener('postrender', onFrame);
					engine.stop();
				}
				function onChunk({ chunk }) {
					if (chunk.cx === cx && chunk.cz === cz && firstMeshMs === undefined) {
						firstMeshMs = performance.now() - start;
					}
				}
				function onFrame() {
					if (firstMeshMs === undefined) return;
					const firstFrameAfterMeshMs = performance.now() - start;
					stop();
					resolve({ firstMeshMs: round(firstMeshMs), firstFrameAfterMeshMs: round(firstFrameAfterMeshMs) });
				}
				streamer.addEventListener('chunkbuilt', onChunk);
				engine.addEventListener('postrender', onFrame);
				const start = performance.now();
				teleport(x, z);
				engine.start();
			});
		}

		let app = window.__showcase;
		const { renderer, post, world } = app.context;
		const gl = renderer.getContext();
		const debug = gl.getExtension('WEBGL_debug_renderer_info');
		const graphics = {
			renderer: gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
			dpr: renderer.getPixelRatio(), widthPx: gl.drawingBufferWidth, heightPx: gl.drawingBufferHeight,
			hdr: post.hdr, workers: world.streamer.workers
		};
		const memory = [];
		try {
			// Same camera, warmup and number of submitted frames in each lifecycle sample.
			for (let cycle = 1; cycle <= config.mountCycles; cycle++) {
				if (!window.__ready) throw new Error(JSON.stringify(app.errors));
				await settleTerrain(app, config.route[0]);
				await frames(app, config.memorySampleFrames);
				const renderer = app.context.renderer;
				const mounted = snapshot(renderer);
				if (renderer.getContext().getError() !== 0) throw new Error(`WebGL error in cycle ${cycle}`);
				window.__dispose();
				memory.push({ cycle, mounted, disposed: snapshot(renderer) });
				history.replaceState(null, '', startUrl);
				app = await mountShowcase();
			}

			if (!window.__ready) throw new Error(JSON.stringify(app.errors));
			const route = [];
			for (const leg of config.route) {
				await settleTerrain(app, leg);
				route.push({ zone: leg.zone, ...await frames(app, config.samplesPerZone) });
			}
			const teleport = await coldTeleport(app);
			if (app.context.renderer.getContext().getError() !== 0) throw new Error('WebGL error on measured route');
			return { graphics, route, teleport, memory };
		} finally {
			window.__dispose();
		}
	}, config);
	if (errors.length) throw new Error([...new Set(errors)].join('\n'));
	console.log(JSON.stringify({ schemaVersion: 1, mode: quick ? 'quick' : 'baseline', config,
		environment: { node: process.version, browser: browser.version(), platform: process.platform,
			arch: process.arch, cpu: cpus()[0]?.model }, ...report }, null, 2));
} finally {
	try { await browser?.close(); }
	finally { await new Promise(resolve => server.close(resolve)); }
}
