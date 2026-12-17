/** Reproducible browser frame, streaming, and resource-count baseline for Forge Showcase. */
import { cpus, release, totalmem } from 'node:os';
import { chromium } from 'playwright-core';
import { createDevServer } from './serve.mjs';

const argv = process.argv.slice(2);
const args = new Set(argv);
const validArgs = ['--quick', '--gpu', '--study', '--vegetation', '--1080p', '--startup=cold', '--startup=warm', '--continuous'];
const continuous = args.has('--continuous');
const startupMode = argv.find(arg => arg.startsWith('--startup='))?.split('=')[1] ?? null;
const vegetation = args.has('--vegetation');
const orderArgs = argv.filter(arg => arg.startsWith('--vegetation-order='));
if (args.size !== argv.length || argv.some(arg => !validArgs.includes(arg) && !/^--vegetation-order=[0-3]$/.test(arg)) ||
	(vegetation && !args.has('--study')) || orderArgs.length > 1 || (orderArgs.length > 0 && !vegetation) ||
	(vegetation && !args.has('--quick') && orderArgs.length !== 1) ||
	(continuous && !startupMode) ||
	(startupMode !== null && (args.has('--study') || args.has('--startup=cold') && args.has('--startup=warm')))) {
	throw new Error('Usage: npm run perf:showcase -- [--quick] [--gpu] [--1080p] [--study [--vegetation --vegetation-order=0|1|2|3] | --startup=cold|--startup=warm [--continuous]] (vegetation order defaults to 0 with --quick)');
}
const vegetationOrder = orderArgs.length ? Number(orderArgs[0].at(-1)) : 0;
const vegetationVariants = [
	{ variant: 'globalGrow' },
	{ variant: 'globalRebuild', rebuild: true },
	{ variant: 'spatialGrow', spatial: true },
	{ variant: 'spatialRebuild', spatial: true, rebuild: true }
];
const quick = args.has('--quick');
const hardware = args.has('--gpu');
const config = {
	quick,
	backend: hardware ? 'hardware' : 'swiftshader',
	viewport: args.has('--1080p') ? { width: 1920, height: 1080 } : { width: 800, height: 450 },
	study: args.has('--study'),
	vegetation,
	...(vegetation && { transitionMinFrames: quick ? 6 : 12 }),
	startup: startupMode,
	...(startupMode && { continuous }),
	startupFrames: quick ? 6 : 60,
	warmupFrames: quick ? 1 : hardware ? 8 : 3,
	samplesPerZone: quick ? 6 : hardware ? 60 : 24,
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
	const runBenchmark = async config => {
		const phaseTimeoutMs = 30000;
		const startUrl = location.href;
		const { mountShowcase } = await import('/examples/forge-showcase.js');
		const round = n => Math.round(n * 100) / 100;
		function summarize(values) {
			if (values.length === 0) return null;
			values.sort((a, b) => a - b);
			const percentile = p => round(values[Math.ceil(values.length * p) - 1]);
			return { p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) };
		}

		function snapshot(renderer) {
			const { geometries, textures } = renderer.info.memory;
			return { geometries, textures };
		}

		// A new WebGLRenderer starts its counters at zero. Also exercise disposal
		// repeatedly on one live context, without destroying its resource cache.
		function terrainCycles({ THREE, TF, renderer }) {
			const scene = new THREE.Scene();
			const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 300);
			camera.position.set(32, 80, 32);
			camera.lookAt(32, 0, 32);
			const before = snapshot(renderer);
			const cycles = [];
			for (let cycle = 1; cycle <= config.mountCycles; cycle++) {
				const terrain = TF.createTerrainSystem({ scene, camera, seed: 7, workers: 0,
					viewDistance: 0, textureSize: 32, water: false, splatmap: { textureSize: 16 } });
				let mounted;
				try {
					terrain.update(0);
					renderer.render(scene, camera);
					mounted = snapshot(renderer);
				} finally {
					terrain.dispose();
				}
				const disposed = snapshot(renderer);
				for (const key of ['geometries', 'textures']) {
					if (mounted[key] <= before[key] || disposed[key] !== before[key]) {
						throw new Error(`Terrain cycle ${cycle}: ${key} ${before[key]} → ${mounted[key]} → ${disposed[key]}`);
					}
				}
				cycles.push({ cycle, mounted, disposed });
			}
			return { before, cycles };
		}

		// Complete streaming before the normal RAF measurement, without spending a
		// rendered frame per worker dispatch. Material and GPU warmup follows below.
		async function settleTerrain(app, leg) {
			const { engine } = app.context;
			engine.stop();
			if (!app.show(leg.api, true) || window.__currentZone !== leg.zone) {
				throw new Error(`Could not navigate to ${leg.zone}`);
			}
			await drainTerrain(app, leg.zone);
		}

		function queuesEmpty({ streamer, details }) {
			const { queued, inFlight } = streamer.stats;
			return !queued && !inFlight && !details.stats.queued;
		}

		function assertTerrainCoverage(streamer, { x, z }, label) {
			const radius = streamer.viewDistance, size = streamer.chunkSize;
			for (let dz = -radius; dz <= radius; dz++) {
				for (let dx = -radius; dx <= radius; dx++) {
					if (!streamer.getChunkAt(x + dx * size, z + dz * size)) {
						throw new Error(`Missing terrain chunk in ${label}: offset ${dx},${dz}`);
					}
				}
			}
		}

		async function drainTerrain(app, label, measurePump = false) {
			const { world, camera, ctl } = app.context;
			ctl.update(0); // teleport updates feet; reconcile the streaming camera before pumping.
			const { streamer, details } = world;
			const pumpCalls = measurePump ? [] : null;
			const workerMessages = measurePump ? [] : null;
			const onWorkerMessage = streamer._onWorkerMessage;
			if (measurePump) {
				// Worker.onmessage looks this up at delivery time. Include callback
				// work (main-thread assembly and listeners), not worker compute/wait.
				streamer._onWorkerMessage = function (entry, message) {
					const start = performance.now();
					try { return onWorkerMessage.call(this, entry, message); }
					finally { workerMessages.push(performance.now() - start); }
				};
			}
			const start = performance.now(), deadline = start + phaseTimeoutMs;
			try {
				while (performance.now() < deadline) {
					const pumpAt = measurePump ? performance.now() : 0;
					streamer.update();
					details.update(0);
					if (measurePump) pumpCalls.push(performance.now() - pumpAt);
					if (queuesEmpty(world)) {
						assertTerrainCoverage(streamer, camera.position, label);
						if (!measurePump) return;
						const total = samples => round(samples.reduce((sum, value) => sum + value, 0));
						return { label, elapsedMs: round(performance.now() - start),
							pumpCpuMs: total(pumpCalls), pumpCallMs: summarize(pumpCalls), pumpCalls: pumpCalls.length,
							workerMessageCpuMs: total(workerMessages), workerMessageCallMs: summarize(workerMessages),
							workerMessages: workerMessages.length };
					}
					await new Promise(resolve => setTimeout(resolve, 0));
				}
				throw new Error(`Terrain did not settle in ${label}`);
			} finally {
				if (measurePump) delete streamer._onWorkerMessage;
			}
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

		async function frames(app, count, measureGpu = false, options = {}) {
			const { engine, renderer } = app.context;
			const gl = renderer.getContext();
			const timer = measureGpu && gl.getExtension('EXT_disjoint_timer_query_webgl2');
			const queries = [];
			const warmupFrames = options.warmupFrames ?? config.warmupFrames;
			let warmup = warmupFrames, previous, activeQuery, firstCpuMs;
			let launchedAt, firstSubmitMs;
			const intervals = [], cpu = [], drawCalls = [], triangles = [];
			let updates = 0, pendingMax = 0, waitMax = 0;
			const frame = engine.frame;
			function beginQuery() {
				if (warmup > 0 || (options.inputTime && options.inputTime() === undefined)) return;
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
					function stop(keepRunning = false) {
						clearTimeout(deadline);
						engine.frame = frame;
						if (timer) engine.removeEventListener('update', beginQuery);
						if (!keepRunning) engine.stop();
					}
					if (timer) {
						gl.getParameter(timer.GPU_DISJOINT_EXT); // Ignore disjoints before this sample.
						engine.addEventListener('update', beginQuery);
					}
					engine.frame = function (dt) {
						try {
							// Keep rendering while Playwright acquires pointer lock. Do not
							// count these frames or issue timing queries before trusted W.
							if (options.inputTime && !cpu.length) {
								launchedAt = options.inputTime();
								if (launchedAt === undefined) return frame.call(this, dt);
							}
							if (warmup === 0) options.beforeFrame?.(cpu.length);
							const start = performance.now();
							try { frame.call(this, options.fixedDt ?? dt); }
							finally {
								if (activeQuery) {
									gl.endQuery(timer.TIME_ELAPSED_EXT);
									activeQuery = null;
								}
							}
							const now = performance.now();
							if (firstCpuMs === undefined) {
								firstCpuMs = round(now - start);
								firstSubmitMs = round(now - launchedAt);
							}
							if (warmup > 0) warmup--;
							else {
								const { shadowUpdates, shadowPending, shadowWaitFrames } = app.context.lights.stats;
								updates += shadowUpdates;
								pendingMax = Math.max(pendingMax, shadowPending);
								waitMax = Math.max(waitMax, shadowWaitFrames);
								if (previous !== undefined) intervals.push(now - previous);
								cpu.push(now - start);
								drawCalls.push(renderer.info.render.calls);
								triangles.push(renderer.info.render.triangles);
								options.afterFrame?.(now, cpu.length, start);
								if (cpu.length >= count && (!options.until || options.until())) {
									stop(options.keepRunning);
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
					launchedAt = performance.now();
					try {
						if (options.launch) {
							if (!options.launch()) throw new Error('Showcase did not hand over gameplay');
						} else if (options.inputTime) {
							if (!engine.running) throw new Error('Expected continuous gameplay');
						} else engine.start();
					} catch (error) {
						stop();
						reject(error);
					}
				});
				if (!measureGpu) return;
				return { samples: cpu.length, firstCpuMs, firstSubmitMs, frameIntervalMs: summarize(intervals), cpuFrameMs: summarize(cpu),
					gpuRenderMs: await gpuTimings(gl, timer, queries),
					shadows: { updates, pendingMax, waitMax },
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

		async function study(app) {
			const { TF, world, renderer, rig, lights } = app.context;
			const results = [];
			async function measure(variant) {
				const data = await frames(app, config.samplesPerZone, true);
				results.push({ variant, chunks: world.streamer.chunks.size, ...data });
			}
			await settleTerrain(app, config.route[0]);
			await measure('lab');
			world.streamer.viewDistance = 8;
			await settleTerrain(app, config.route[0]);
			await measure('large');
			const pages = Object.values(world.details.batchers).flatMap(b => b.pages.map(p => p.mesh));
			const visible = pages.filter(mesh => mesh.visible);
			for (const mesh of visible) mesh.visible = false;
			await measure('largeNoDetails');
			for (const mesh of visible) mesh.visible = true;
			renderer.setPixelRatio(0.5);
			await measure('largeHalfResolution');
			renderer.setPixelRatio(1);
			await measure('largeRestored');
			world.streamer.viewDistance = 5;
			await settleTerrain(app, { zone: 'lighting', api: 'LightManager' });
			await measure('lighting');
			// Give both shadow casters identical demand, independent of RAF cadence.
			const torches = lights.entries.filter(e => e.group === 'lighting-zone' && e.shadow);
			if (torches.length !== 2 || !torches.every(e => e.active)) throw new Error('Expected two visible shadow torches');
			const heights = torches.map(e => e.light.position.y);
			let step = 0;
			const motion = { update() {
				const offset = 0.1 * Math.sin(++step * 0.2);
				for (let i = 0; i < torches.length; i++) torches[i].light.position.y = heights[i] + offset;
			} };
			app.context.engine.addSystem(motion, -1);
			for (const budget of [1, 2]) {
				step = 0;
				lights.shadowBudget = budget;
				await measure(`movingBudget${budget}`);
				const { updates, waitMax, pendingMax } = results.at(-1).shadows;
				if (updates !== config.samplesPerZone * budget || waitMax > 2 - budget || pendingMax > 2 - budget) {
					throw new Error(`Moving shadow budget ${budget}: ${JSON.stringify({ updates, waitMax, pendingMax })}`);
				}
			}
			app.context.engine.removeSystem(motion);
			for (let i = 0; i < torches.length; i++) torches[i].light.position.y = heights[i];
			for (const preset of TF.SHADOW_QUALITY_ORDER) {
				TF.applyShadowQuality(preset, { rig, lights });
				await measure(preset);
			}
			TF.applyShadowQuality('high', { rig, lights });
			await measure('highRevisit');
			return results;
		}

		function graphicsInfo({ renderer, world, post }) {
			const gl = renderer.getContext();
			const debug = gl.getExtension('WEBGL_debug_renderer_info');
			const rendererName = gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
			if (config.backend === 'hardware' &&
				(!debug || /swiftshader|llvmpipe|softpipe|software|lavapipe|warp|microsoft basic/i.test(rendererName))) {
				throw new Error(`Could not verify a hardware WebGL renderer: ${rendererName}`);
			}
			return {
				renderer: rendererName, dpr: renderer.getPixelRatio(),
				widthPx: gl.drawingBufferWidth, heightPx: gl.drawingBufferHeight,
				hdr: post.hdr, workers: world.streamer.workers
			};
		}

		async function startup(app) {
			const { engine, ctl, input, vm, renderer } = app.context;
			const { beginGameplay, warmup, stages, terrain, readyMs, readyAt } = app.startup;
			if (warmup !== (config.startup === 'warm') || input.enabled || engine.running ||
				window.__currentZone !== 'lab' || vm.visible) {
				throw new Error('Showcase did not honor ordinary lab startup or gameplay hold');
			}
			let firstGameplayAt, lastGameplayAt, keyAt, movementStart, firstMovementAt, handsDrawn = 0, handsBeforeW = 0;
			const firstGameplay = await frames(app, config.startupFrames, true, { warmupFrames: 0, launch: beginGameplay,
				keepRunning: config.continuous,
				afterFrame: now => { firstGameplayAt ??= now; lastGameplayAt = now; } });
			const before = ctl.feet.clone();
			const hand = vm.items[0].object;
			const onAfterRender = hand.onAfterRender;
			hand.onAfterRender = function (...args) {
				if (keyAt === undefined) handsBeforeW++;
				else handsDrawn++;
				onAfterRender.apply(this, args);
			};
			function onKeyDown(event) {
				if (!event.isTrusted || event.code !== 'KeyW' || keyAt !== undefined) return;
				keyAt = performance.now();
				before.copy(ctl.feet);
			}
			window.addEventListener('keydown', onKeyDown);
			try {
				const capture = () => frames(app, config.startupFrames, true, { warmupFrames: 0,
					inputTime: config.continuous ? () => keyAt : undefined,
					afterFrame: (now, index, start) => {
						if (index !== 1) return;
						movementStart = start;
						firstMovementAt = now;
						if (handsDrawn === 0) throw new Error('Hands were not drawn on the first movement frame');
					} });
				// Arm before the click: awaiting the keyboard RPC can miss the first RAF.
				let firstMovement;
				if (config.continuous) [firstMovement] = await Promise.all([capture(), window.startBenchmarkMovement()]);
				else await window.startBenchmarkMovement();
				if (!input.pointerLocked || document.pointerLockElement !== renderer.domElement ||
					!vm.visible || !input.keys.has('KeyW') || keyAt === undefined) {
					throw new Error('Real pointer lock, hands visibility, or trusted W input was missing');
				}
				if (!config.continuous) firstMovement = await capture();
				const horizontalDistance = Math.hypot(before.x - ctl.feet.x, before.z - ctl.feet.z);
				if (horizontalDistance < 0.01) throw new Error('W did not move the camera horizontally');
				return { warmup, stages, terrain, readyMs, navigationToReadyMs: readyAt, firstGameplay, firstMovement,
					firstGameplayToWMs: round(keyAt - firstGameplayAt), lastGameplayFrameToWMs: round(keyAt - lastGameplayAt),
					wToFrameStartMs: round(movementStart - keyAt), handsBeforeW,
					wToFirstMovementSubmitMs: round(firstMovementAt - keyAt),
					handsDrawn, horizontalDistance };
			} finally {
				window.removeEventListener('keydown', onKeyDown);
				hand.onAfterRender = onAfterRender;
			}
		}

		async function runVegetation(app, visual) {
			const { engine, world, camera, ctl, renderer, post } = app.context;
			const { streamer, details } = world;
			streamer.viewDistance = config.quick ? 3 : 8;
			await settleTerrain(app, config.route[0]);
			// Start each trial with the same population order, including when a
			// per-type budget caps it.
			details.clear();
			const chunks = [...streamer.chunks.values()].sort((a, b) => a.cz - b.cz || a.cx - b.cx);
			for (const { cx, cz } of chunks) details.populateChunk(cx, cz);
			details.update(0);
			const dt = 1 / 60;
			const { x, y, z } = camera.position;
			const boundary = (Math.floor(x / streamer.chunkSize) + 1) * streamer.chunkSize;
			const expectedChunks = (2 * streamer.viewDistance + 1) ** 2;
			const initialChunk = streamer.getChunkAt(x, z);
			if (!initialChunk || chunks.length !== expectedChunks) throw new Error('Unexpected large scene chunk count');
			const { x: farX, z: farZ } = config.coldDestination;
			const beforeBoundary = { x: boundary - 0.25, y, z };
			const path = [
				{ label: 'afterBoundary', x: boundary + 0.25, y, z },
				{ label: 'teleport', x: farX, y: world.groundHeight(farX, farZ) + 15, z: farZ },
				{ label: 'return', x, y, z }
			];
			const gl = renderer.getContext();
			function moveTo({ x, y, z }) {
				ctl.teleport(x, y - ctl.eyeHeight, z);
			}
			function assertMoved(label) {
				if (label === 'teleport' && streamer.getChunkAt(x, z)) {
					throw new Error('Teleport did not unload the original chunk');
				}
				if (label === 'return' && streamer.getChunkAt(x, z) === initialChunk) {
					throw new Error('Return did not reload the original chunk');
				}
			}

			let result;
			if (visual) {
				// Separate fresh scene: no variable number of RAF submits/worker
				// completions in the timed path can alter the pixel sample ticks.
				const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
				const images = [], settledStreaming = [];
				function capture(label) {
					engine.frame(dt);
					gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
					if (!pixels.some((value, i) => (i & 3) !== 3 && value !== 0)) throw new Error(`Blank frame at ${label}`);
					images.push({ label, rgba: pixels.toBase64() });
				}
				post.setTAA({ enabled: true });
				post.resetHistory();
				capture('large');
				for (const leg of [{ label: 'beforeBoundary', ...beforeBoundary }, ...path]) {
					moveTo(leg);
					settledStreaming.push(await drainTerrain(app, leg.label, true));
					capture(leg.label);
					assertMoved(leg.label);
				}
				result = { images, settledStreaming };
			} else {
				const large = await frames(app, config.samplesPerZone, true, { fixedDt: dt });
				moveTo(beforeBoundary);
				await drainTerrain(app, 'beforeBoundary');
				const transitions = [];
				for (const leg of path) {
					const { label } = leg;
					const origin = streamer.chunkIndexAt(camera.position.x, camera.position.z);
					const destination = streamer.chunkIndexAt(leg.x, leg.z);
					if (origin.cx === destination.cx && origin.cz === destination.cz) {
						throw new Error(`${label} did not cross a chunk boundary`);
					}
					let movedAt, settledMs;
					const measured = await frames(app, config.transitionMinFrames, true, {
						fixedDt: dt, warmupFrames: 1,
						beforeFrame(index) {
							if (index !== 0) return;
							movedAt = performance.now();
							moveTo(leg);
						},
						afterFrame(now, index) {
							if (index === 1) {
								const rendered = streamer.chunkIndexAt(camera.position.x, camera.position.z);
								if (rendered.cx !== destination.cx || rendered.cz !== destination.cz) {
									throw new Error(`First ${label} frame was not in the destination chunk`);
								}
							}
							if (settledMs === undefined && queuesEmpty(world)) {
								assertTerrainCoverage(streamer, leg, label);
								settledMs = round(now - movedAt);
							}
						},
						until: () => settledMs !== undefined
					});
					transitions.push({ label, settledMs, ...measured });
					assertMoved(label);
				}
				const returned = await frames(app, config.samplesPerZone, true, { fixedDt: dt });
				result = { chunks: expectedChunks, large, returned, transitions };
			}
			if (gl.getError() !== gl.NO_ERROR) throw new Error('WebGL error in vegetation trial');
			return result;
		}

		let app = window.__showcase;
		const memory = [];
		try {
			if (!window.__ready) throw new Error(JSON.stringify(app.errors));
			if (config.startup !== null) return { graphics: graphicsInfo(app.context), startup: await startup(app) };
			if (config.trial) {
				const { variant, spatial, rebuild } = config.trial;
				const { pageGrouping, rebuildPageBounds } = app.context.world.details;
				if (pageGrouping !== (spatial ? 'spatial' : 'global') || rebuildPageBounds !== Boolean(rebuild)) {
					throw new Error(`Showcase did not activate ${variant}`);
				}
				return { graphics: graphicsInfo(app.context), ...await runVegetation(app, config.visual) };
			}
			// Same camera, warmup and number of submitted frames in each lifecycle sample.
			for (let cycle = 1; cycle <= config.mountCycles; cycle++) {
				if (!window.__ready) throw new Error(JSON.stringify(app.errors));
				await settleTerrain(app, config.route[0]);
				graphicsInfo(app.context);
				await frames(app, config.memorySampleFrames);
				const renderer = app.context.renderer;
				const mounted = snapshot(renderer);
				if (renderer.getContext().getError() !== 0) throw new Error(`WebGL error in cycle ${cycle}`);
				window.__dispose();
				memory.push({ cycle, mounted, disposed: snapshot(renderer) });
				history.replaceState(null, '', startUrl);
				app = await mountShowcase();
			}
			for (const key of ['geometries', 'textures']) {
				const residuals = memory.map(c => c.disposed[key]);
				if (residuals.at(-1) > residuals[0]) throw new Error(`Showcase ${key} grew after disposal: ${residuals}`);
			}

			if (!window.__ready) throw new Error(JSON.stringify(app.errors));
			const graphics = graphicsInfo(app.context);
			const route = [];
			for (const leg of config.route) {
				await settleTerrain(app, leg);
				route.push({ zone: leg.zone, ...await frames(app, config.samplesPerZone, true) });
			}
			const teleport = await coldTeleport(app);
			const variants = config.study ? await study(app) : [];
			const terrainMemory = terrainCycles(app.context);
			if (app.context.renderer.getContext().getError() !== 0) throw new Error('WebGL error on measured route');
			return { graphics, route, teleport, memory, terrainMemory, variants };
		} finally {
			window.__dispose();
		}
	};

	async function measurePage(trial, visual = false) {
		// Browser.newPage also creates an isolated browser context. Close it before
		// the next trial to avoid concurrent workers, render loops, or JS caches.
		const page = await browser.newPage({ viewport: config.viewport, deviceScaleFactor: 1 });
		page.on('pageerror', err => errors.push(err.message));
		page.on('console', msg => { if (msg.type() === 'error' || msg.type() === 'warning') errors.push(msg.text()); });
		const origin = `http://127.0.0.1:${server.address().port}`;
		const url = new URL(startupMode === null
			? '/examples/forge-showcase.html?shot=1&zone=lab&cam=wide&api=WaterSurface'
			: '/examples/forge-showcase.html?zone=lab', origin);
		if (trial || startupMode !== null) {
			url.searchParams.set('warmup', startupMode === 'warm' ? '1' : '0');
			url.searchParams.set('startupHold', '1');
		}
		if (trial?.spatial) url.searchParams.set('detailPages', 'spatial');
		if (trial?.rebuild) url.searchParams.set('detailBounds', '1');
		try {
			if (startupMode !== null) {
				await page.exposeFunction('startBenchmarkMovement', async () => {
					await page.mouse.click(config.viewport.width / 2, config.viewport.height / 2);
					await page.waitForFunction(() => {
						const { renderer, input, vm } = window.__showcase.context;
						return document.pointerLockElement === renderer.domElement && input.pointerLocked && vm.visible;
					}, null, { timeout: 10000 });
					await page.keyboard.down('w');
				});
			}
			await page.goto(url.href);
			await page.waitForFunction(() => window.__showcase !== undefined, null, { timeout: 120000 });
			return await page.evaluate(runBenchmark, { ...config, trial, visual });
		} finally {
			if (startupMode !== null) await page.keyboard.up('w');
			await page.close();
		}
	}

	async function vegetationReport() {
		// Williams square: over four runs, every strategy occupies each position
		// and immediately follows each other strategy once.
		const trials = [0, 1, 3, 2].map(i => vegetationVariants[(i + vegetationOrder) % vegetationVariants.length]);
		const measured = new Map(), references = new Map();
		let graphics;
		for (const trial of trials) {
			const { graphics: trialGraphics, ...data } = await measurePage(trial);
			graphics ??= trialGraphics;
			if (JSON.stringify(graphics) !== JSON.stringify(trialGraphics)) throw new Error('Graphics differed across trials');
			measured.set(trial.variant, { variant: trial.variant, ...data });
		}
		const before = measured.get('globalGrow').large.triangles.p50;
		// Visual order is independent of performance order and always starts with
		// the globalGrow reference, so only one set of reference images is kept.
		for (const trial of vegetationVariants) {
			const { images, settledStreaming } = await measurePage(trial, true);
			const result = measured.get(trial.variant);
			result.settledStreaming = settledStreaming;
			result.triangleReduction = (before - result.large.triangles.p50) / before;
			result.checks = images.map(({ label, rgba }) => {
				const pixels = Buffer.from(rgba, 'base64');
				const reference = references.get(label);
				let changed = 0, maxChannelDelta = 0;
				if (!reference) references.set(label, pixels);
				else {
					for (let i = 0; i < pixels.length; i += 4) {
						const delta = Math.max(Math.abs(pixels[i] - reference[i]),
							Math.abs(pixels[i + 1] - reference[i + 1]), Math.abs(pixels[i + 2] - reference[i + 2]));
						if (delta > 2) changed++;
						if (delta > maxChannelDelta) maxChannelDelta = delta;
					}
				}
				const changedFraction = changed / (pixels.length / 4);
				return { label, changed, changedFraction, maxChannelDelta, pass: changedFraction <= 0.001 };
			});
		}
		return { graphics, vegetationOrder, vegetation: [...measured.values()],
			settledStreamingScope: 'pumpCpuMs times synchronous streamer.update + details.update; workerMessageCpuMs times main-thread reply handlers including assembly and listeners. Both are elapsed times on the main thread, excluding off-thread work, delivery overhead before the handler, waits between calls, and all rendering.' };
	}

	const report = config.vegetation ? await vegetationReport() : await measurePage();
	if (errors.length) throw new Error([...new Set(errors)].join('\n'));
	console.log(JSON.stringify({ schemaVersion: 3,
		mode: startupMode !== null ? 'startup' : config.vegetation ? 'vegetation' : quick ? 'quick' : 'baseline', config,
		environment: { node: process.version, browser: browser.version(), platform: process.platform,
			arch: process.arch, kernel: release(), cpu: cpus()[0]?.model, ramBytes: totalmem() }, ...report }, null, 2));
} finally {
	try { await browser?.close(); }
	finally { await new Promise(resolve => server.close(resolve)); }
}
