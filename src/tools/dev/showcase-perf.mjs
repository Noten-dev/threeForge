/** Reproducible browser frame, streaming, and resource-count baseline for Forge Showcase. */
import { cpus } from 'node:os';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';

const argv = process.argv.slice(2);
const args = new Set(argv);
if (args.size !== argv.length || argv.some(arg => arg !== '--quick' && arg !== '--gpu')) {
	throw new Error('Usage: npm run perf:showcase -- [--quick] [--gpu]');
}
const quick = args.has('--quick');
const hardware = args.has('--gpu');
const config = {
	backend: hardware ? 'hardware' : 'swiftshader',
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
	browser = await chromium.launch(hardware
		? { channel: 'chromium', args: ['--enable-gpu', '--disable-software-rasterizer', '--no-sandbox'] }
		: { args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox'] });
	const page = await browser.newPage({ viewport: config.viewport, deviceScaleFactor: 1 });
	page.on('pageerror', err => errors.push(err.message));
	page.on('console', msg => { if (msg.type() === 'error' || msg.type() === 'warning') errors.push(msg.text()); });
	const origin = `http://127.0.0.1:${server.address().port}`;
	await page.goto(origin + '/examples/forge-showcase.html?shot=1&zone=lab&cam=wide&api=WaterSurface');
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

		async function gpuTimings(gl, timer, queries) {
			if (!timer) return { status: 'unsupported', samples: 0 };
			gl.flush();
			const deadline = performance.now() + phaseTimeoutMs;
			do {
				if (gl.getParameter(timer.GPU_DISJOINT_EXT)) return { status: 'disjoint', samples: 0 };
				if (queries.every(query => gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE))) {
					const times = queries.map(query => gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6);
					return { status: 'ok', samples: times.length, ...summarize(times) };
				}
				await new Promise(resolve => setTimeout(resolve, 4));
			} while (performance.now() < deadline);
			throw new Error(`GPU timing queries did not complete in ${window.__currentZone}`);
		}

		async function frames(app, count, measureGpu = false) {
			const { engine, renderer } = app.context;
			const gl = renderer.getContext();
			const timer = measureGpu && gl.getExtension('EXT_disjoint_timer_query_webgl2');
			const queries = [];
			let warmup = config.warmupFrames, previous, activeQuery;
			const intervals = [], cpu = [], drawCalls = [], triangles = [];
			const frame = engine.frame;
			function beginQuery() {
				if (warmup > 0) return;
				const query = gl.createQuery();
				if (!query) throw new Error('Could not allocate a GPU timing query');
				gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
				activeQuery = query;
				queries.push(query);
			}
			try {
				await new Promise((resolve, reject) => {
					const deadline = setTimeout(() => {
						stop();
						reject(new Error(`Frame capture timed out in ${window.__currentZone}`));
					}, phaseTimeoutMs);
					function stop() {
						clearTimeout(deadline);
						engine.frame = frame;
						if (timer) engine.removeEventListener('update', beginQuery);
						engine.stop();
					}
					if (timer) {
						gl.getParameter(timer.GPU_DISJOINT_EXT); // Ignore disjoints before this sample.
						engine.addEventListener('update', beginQuery);
					}
					engine.frame = function (dt) {
						try {
							const start = performance.now();
							try { frame.call(this, dt); }
							finally {
								if (activeQuery) {
									gl.endQuery(timer.TIME_ELAPSED_EXT);
									activeQuery = null;
								}
							}
							const now = performance.now();
							if (warmup > 0) warmup--;
							else {
								intervals.push(now - previous);
								cpu.push(now - start);
								drawCalls.push(renderer.info.render.calls);
								triangles.push(renderer.info.render.triangles);
								if (intervals.length === count) {
									stop();
									resolve();
								}
							}
							previous = now;
						} catch (error) {
							stop();
							reject(error);
						}
						return this;
					};
					engine.start();
				});
				if (!measureGpu) return;
				return { samples: count, frameIntervalMs: summarize(intervals), cpuFrameMs: summarize(cpu),
					gpuRenderMs: await gpuTimings(gl, timer, queries),
					drawCalls: summarize(drawCalls), triangles: summarize(triangles) };
			} finally {
				for (const query of queries) gl.deleteQuery(query);
			}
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
		const rendererName = gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
		if (config.backend === 'hardware' &&
			(!debug || /swiftshader|llvmpipe|softpipe|software|lavapipe|warp|microsoft basic/i.test(rendererName))) {
			throw new Error(`Could not verify a hardware WebGL renderer: ${rendererName}`);
		}
		const graphics = {
			renderer: rendererName,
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
				route.push({ zone: leg.zone, ...await frames(app, config.samplesPerZone, true) });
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
