import * as THREE from 'three';
import * as TF from 'threeforge';
import { createInterface } from './interface.js';
import { buildWorld } from './world.js';
import { buildEquipment, buildRadio } from './equipment.js';
import { SITES, MAIN_TRAIL, EAST_TRAIL } from './route.js';
import { MAX_PITCH, advance, captureProgress, createRun, insideValley, objective, prompts, report, restoreRun } from './state.js';
import { webglSession } from '../webgl-recovery.js';

const solidGroup = 1, playerGroup = 2, probeGroup = 4, sensorGroup = 8;
const coarse = matchMedia('(pointer: coarse)').matches;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const test = new URLSearchParams(location.search).has('test');
const { clamp, radToDeg } = THREE.MathUtils;

async function mount() {
	const cleanups = [];
	const events = new AbortController();
	let disposed = false;
	function own(resource) {
		cleanups.push(() => resource.dispose());
		return resource;
	}
	function on(target, type, listener) {
		target.addEventListener(type, listener, { signal: events.signal });
	}
	function dispose() {
		if (disposed) return;
		disposed = true;
		events.abort();
		for (let i = cleanups.length - 1; i >= 0; i--) cleanups[i]();
		cleanups.length = 0;
	}
	try {
		let run = createRun(), screen = 'intro', returnScreen = 'playing';
		let quality = coarse ? 'low' : 'high', muted = false, detourReached = false, hint = '';
		let captionIndex = 0, captionClock = 0, viewClock = 0, stride = 0, mood = 'start';
		const touchKeys = new Set(), nearby = new Set();
		const actions = { start, pause, resume, restart, map, interact, choose,
			capture: () => captureProgress(run, controller, detourReached), restore,
			quality: setQuality, mute, move, look, lock };
		const ui = own(createInterface({ actions, sites: SITES, mainTrail: MAIN_TRAIL, eastTrail: EAST_TRAIL }));
		const renderer = own(new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' }));
		const canvas = renderer.domElement;
		ui.viewport.append(canvas);
		cleanups.push(() => canvas.remove());
		renderer.shadowMap.enabled = true;
		renderer.toneMapping = THREE.ACESFilmicToneMapping;
		renderer.toneMappingExposure = 1.12;
		const scene = new THREE.Scene();
		const camera = new THREE.PerspectiveCamera(63, 1, .075, 340);
		const engine = own(new TF.Engine({ renderer, scene, camera }));
		const rig = own(TF.createLightRig({ scene, camera, time: 17.15, autoAdvance: false }));
		rig.cycle.autoAdvance = false;
		engine.addSystem(rig, -32);
		const fog = new TF.FogManager({ scene, camera, sunCycle: rig.cycle, distanceScale: 3.5 });
		engine.addSystem(fog, -25);
		const post = own(new TF.PostPipeline({ renderer, scene, camera, fog,
			bloom: { enabled: true, threshold: 1.25, intensity: .2 },
			grade: { vignette: .24, saturation: 1.05, tint: 0xfff8ec },
			ao: { enabled: true, samples: 8, lights: { hemi: rig.hemi, sun: rig.sun, moon: rig.moon } },
		}));
		post.attach(engine);
		const audio = own(new TF.AudioManager({ masterVolume: .48 }));
		audio.setListener(camera);
		engine.addSystem(audio, 100);
		const particles = own(new TF.ParticleManager({ scene, camera, fog, quality: 'medium' }));
		engine.addSystem(particles, 24);
		const weather = own(new TF.WeatherManager({ camera, fog, particles, audio }));
		engine.addSystem(weather, -18);
		const sky = own(TF.createSkySystem({ scene, camera, engine, fog, lights: rig, weather, post,
			sky: { radius: 300, sunset: { enabled: true }, atmosphere: { enabled: true, turbidity: 2.7 } },
			clouds: { coverage: .47, layers: [{ altitude: 105, thickness: .85, seed: 56 }] },
		}));
		const physics = new TF.PhysicsWorld({ contactEvents: true, heightfieldGroup: solidGroup, heightfieldMask: playerGroup, iterations: 6 });
		cleanups.push(() => physics.clear());
		const scenery = own(buildWorld({ scene, camera, engine, physics, fog, rig, sky, renderer, post, solidGroup, playerGroup, probeGroup }));
		const { world, ground, targets } = scenery;
		weather.waterLevel = world.waterLevel;
		weather.setGround(ground);
		const equipment = own(await buildEquipment({ scene, engine, camera, physics, ground, solidGroup, playerGroup, probeGroup, fog }));
		const radio = own(buildRadio(engine, camera));
		const sparks = particles.createSystem({ capacity: 96, additive: true });
		const input = own(new TF.InputManager(canvas));
		input.setContext('playing')
			.bindAxis('pan', 'ArrowLeft', 'ArrowRight')
			.bindAxis('tilt', 'ArrowUp', 'ArrowDown')
			.setContext('intro');
		const controllerInput = {
			get pointerLocked() { return input.pointerLocked; },
			consumeMouseDelta: out => input.consumeMouseDelta(out),
			isKeyDown: code => input.isKeyDown(code) || touchKeys.has(code),
		};
		const controller = new TF.FirstPersonController({ camera, input: controllerInput, groundFn: ground, maxPitch: MAX_PITCH,
			capsule: { world: physics, collisionGroup: playerGroup, collisionMask: solidGroup, stepHeight: .45 },
			speed: 3.35, sprintSpeed: 5.55, jumpSpeed: 0, headBobAmp: reducedMotion ? 0 : .028, enabled: false,
		});
		controller.attach(engine, -12);
		cleanups.push(() => controller.detach());
		const probe = physics.addBody({ mass: 0, radius: .26, sensor: true, collisionGroup: probeGroup, collisionMask: sensorGroup });
		const sensors = [];
		for (const [site, target] of Object.entries(targets)) {
			const width = site === 'mark' ? 5.5 : 3.75;
			sensors.push(physics.addBody({ mass: 0, shape: 'box', sensor: true, position: target,
				halfExtents: new THREE.Vector3(width, 3.3, width), userData: site, collisionGroup: sensorGroup, collisionMask: probeGroup }));
		}
		function contact({ a, b }, entered) {
			const sensor = a === probe ? b : b === probe ? a : null;
			if (!sensor) return;
			if (entered) nearby.add(sensor.userData);
			else nearby.delete(sensor.userData);
		}
		physics.addEventListener('contactenter', event => contact(event, true));
		physics.addEventListener('contactexit', event => contact(event, false));
		engine.addSystem({ fixedUpdate(dt) {
			if (screen !== 'playing') return;
			controlLook(dt);
		} }, -13);
		engine.addSystem({ fixedUpdate(dt) {
			if (screen !== 'playing') return;
			const { x, y, z } = controller.feet;
			if (!insideValley(x, y, z)) {
				const safe = detourReached ? SITES.mark : SITES.spawn;
				teleport(safe.x, safe.z);
				hint = 'Мира вернулась на тропу.';
			}
			probe.position.copy(controller.feet);
			probe.position.y += .8;
			physics.step(dt);
			if (run.route === 'detour' && nearby.has('mark')) detourReached = true;
		} }, -11);
		const ray = new THREE.Vector3();
		const rayFilter = { collisionGroup: probeGroup, collisionMask: solidGroup };
		const rayHit = { point: new THREE.Vector3() };
		function reachable(site) {
			if (!nearby.has(site)) return false;
			const range = ray.subVectors(targets[site], camera.position).length();
			return range <= 3.85 && (range <= .65
				|| !physics.raycast(camera.position, ray.multiplyScalar(1 / range), range - .65, rayHit, rayFilter));
		}
		function currentTarget() {
			const { phase, route, mark } = run;
			if (reachable(phase)) return phase;
			return (phase === 'relay' || phase === 'tower') && route === 'detour' && !mark && reachable('mark') ? 'mark' : null;
		}
		function advanceScene(next, immediate = false) {
			mood = next;
			if (next === 'rain') {
				weather.setMode('rain', immediate);
				sky.setLook('clear-noon', { time: 17.48, fog: { color: 0x899eaa, distanceScale: 2.8 }, clouds: { coverage: .82 } }, { duration: immediate ? 0 : 3.5 });
			} else if (next === 'ending') {
				weather.setMode('clear');
				sky.setLook('coral-sunset', { time: 17.65, fog: { color: 0xd5a785, distanceScale: 5 }, clouds: { coverage: .44 } }, { duration: 2.4 });
			} else {
				weather.setMode('clear', true);
				sky.setLook('golden-dawn', { time: 17.15, fog: { color: 0xb9a893, distanceScale: 4.8 }, clouds: { coverage: .46 } });
			}
		}
		function emit(site) {
			const position = equipment.position(site);
			audio.playTone({ position, freq: 810, freqEnd: 530, duration: .37, gain: .22, type: 'triangle' });
			sparks.burst({ position, speed: { min: .35, max: 1.25 }, life: { min: .32, max: .75 },
				size0: .13, size1: 0, color0: new THREE.Color(0xffcc79), color1: new THREE.Color(0xff821f), gravityScale: .1 }, 24);
		}
		function interact() {
			if (screen !== 'playing') return;
			const site = currentTarget();
			if (!site) {
				hint = 'Подойдите к объекту. Направление отмечено в путевом листе.';
				return render();
			}
			if (site === 'gate') return setScreen('choice');
			if (site === 'relay' && run.route === 'detour' && !detourReached) {
				hint = 'Сначала пройдите восточную тропу до старой метки.';
				return render();
			}
			if (!advance(run, site)) return;
			hint = '';
			captionIndex = run.log.length - (site === 'mark' ? 2 : 1);
			captionClock = 0;
			if (site === 'gauge') advanceScene('rain');
			if (site === 'relay') { equipment.takeRelay(); emit(site); }
			if (site === 'tower') {
				equipment.transmit();
				emit(site);
				advanceScene('ending');
				setScreen('ending');
				// Look back over the traversed valley from the top of the mast.
				const { x, z } = SITES.tower;
				camera.position.set(x + 2.8, ground(x, z) + 18, z - 4.5);
				camera.lookAt(3, ground(3, -9) + 1.8, -9);
				post.resetHistory();
			}
			render();
		}
		function choose(route) {
			if (screen !== 'choice' || !advance(run, route)) return;
			if (route === 'clear') {
				scenery.clearGate();
				audio.playTone({ position: targets.gate, freq: 117, freqEnd: 48, duration: .8, gain: .17, type: 'triangle' });
			}
			hint = '';
			captionIndex = run.log.length - 1;
			captionClock = 0;
			setScreen('playing');
		}
		let wind, river, rain;
		function audioStart() {
			audio.unlock();
			if (wind || !audio.ctx) return;
			audio.registerBuffer('wind', audio.makeNoiseBuffer({ color: 'brown', seconds: 4 }));
			audio.registerBuffer('water', audio.makeNoiseBuffer({ color: 'pink', seconds: 3 }));
			audio.registerBuffer('rain', audio.makeNoiseBuffer({ color: 'white', seconds: 3 }));
			audio.registerBuffer('radio', audio.makeNoiseBuffer({ color: 'pink', seconds: .24, decay: 12 }));
			audio.registerBuffer('step', audio.makeNoiseBuffer({ color: 'brown', seconds: .17, decay: 22 }));
			wind = audio.play('wind', { loop: true, gain: .13 });
			river = audio.play('water', { loop: true, gain: .21, position: targets.gate });
			rain = audio.play('rain', { loop: true, gain: 0 });
		}
		cleanups.push(() => { wind?.stop(); river?.stop(); rain?.stop(); });
		function mute(value) { muted = value; audio.setVolume(value ? 0 : .48); if (!value) audioStart(); render(); }
		function move(code, down) { if (down && screen === 'playing') touchKeys.add(code); else touchKeys.delete(code); }
		function look(dx, dy) {
			if (screen !== 'playing') return;
			controller.yaw -= dx * .004;
			controller.pitch = clamp(controller.pitch - dy * .004, -MAX_PITCH, MAX_PITCH);
		}
		function controlLook(dt) {
			look(input.axis('pan') * dt * 500, input.axis('tilt') * dt * 330);
		}
		function lock() { if (screen === 'playing' && !coarse && !test) input.lockPointer(); }
		function setScreen(next) {
			screen = next;
			input.setContext(next);
			controller.enabled = next === 'playing';
			if (!controller.enabled) {
				touchKeys.clear();
				if (input.pointerLocked) input.unlockPointer();
			}
			render();
		}
		function pause() { if (screen === 'playing') setScreen('pause'); }
		function resume() { if (screen === 'pause') setScreen('playing'); }
		function map() {
			if (screen === 'map') setScreen(returnScreen);
			else if (screen === 'playing' || screen === 'pause') { returnScreen = screen; setScreen('map'); }
		}
		function teleport(x, z, y = ground(x, z)) {
			controller.teleport(x, y, z);
			camera.position.copy(controller.feet);
			camera.position.y += controller.eyeHeight;
			camera.rotation.set(controller.pitch, controller.yaw, 0, 'YXZ');
			// Повторная загрузка внутри того же датчика не даёт нового contactenter.
			probe.position.set(x, y + .8, z);
			nearby.clear();
			const bounds = new THREE.Box3();
			for (const sensor of sensors) {
				if (sensor.getBounds(bounds).distanceToPoint(probe.position) <= probe.radius) nearby.add(sensor.userData);
			}
			post.resetHistory();
		}
		function spawn() {
			controller.yaw = 0; controller.pitch = .01;
			teleport(SITES.spawn.x, SITES.spawn.z);
		}
		function start() {
			if (!advance(run, 'start')) return;
			audioStart(); spawn(); setScreen('playing');
		}
		function resetProgress(next, reached) {
			run = next; hint = ''; detourReached = reached;
			captionIndex = run.log.length; captionClock = 0; stride = 0;
			sparks.clear();
			scenery.restoreGate(run.route === 'clear');
			equipment.reset();
			if (run.phase === 'tower') equipment.takeRelay();
			advanceScene(run.phase === 'intro' || run.phase === 'gauge' ? 'start' : 'rain', true);
		}
		function restart() {
			resetProgress(createRun(), false);
			start();
		}
		function restore(state) {
			const next = restoreRun(state);
			if (!next || disposed || !input.enabled) return false;
			audioStart();
			resetProgress(next, state.detourReached);
			controller.yaw = state.yaw; controller.pitch = state.pitch;
			const [x, y, z] = state.feet;
			teleport(x, z, y);
			// До снятия паузы нужна и дальняя часть тропы, видимая между деревьями.
			world.streamer.preload(3);
			setScreen('playing');
			return true;
		}
		function resize() {
			const width = ui.viewport.clientWidth || innerWidth, height = ui.viewport.clientHeight || innerHeight;
			camera.aspect = width / height;
			camera.updateProjectionMatrix();
			renderer.setSize(width, height);
			post.setSize(canvas.width, canvas.height);
			post.resetHistory();
		}
		function setQuality(value) {
			quality = value;
			const high = value === 'high';
			renderer.setPixelRatio(Math.min(devicePixelRatio, high ? 1.4 : 1));
			TF.applyShadowQuality(high ? 'medium' : 'low', { rig });
			post.setAO({ enabled: high });
			post.setQuality(high ? 'high' : 'fast');
			post.fxaa = true;
			post.setGodRays(high);
			particles.setQuality(high ? 'medium' : 'low');
			if (world.water?.planarReflection) world.water.planarReflection.enabled = high;
			if (world.water?.refractionOptions.enabled) world.water.bindPostPipeline(high ? post : null);
			resize(); render();
		}
		function render() {
			const [chapter, title, detail, nextTarget] = objective(run);
			const target = run.phase === 'relay' && run.route === 'detour' && !detourReached ? 'mark' : nextTarget;
			const { x, z } = controller.feet;
			const distance = Math.hypot(SITES[target].x - x, SITES[target].z - z);
			const focus = screen === 'playing' ? currentTarget() : null;
			ui.render({ screen, objective: title, detail: hint || detail, chapter, radio: run.log[captionIndex] ?? null,
				log: run.log, prompt: focus ? prompts[focus] : null, bearing: (radToDeg(-controller.yaw) % 360 + 360) % 360,
				distance, position: [x, z], target, route: run.route, report: report(run), mark: run.mark, muted, quality, locked: input.pointerLocked });
		}
		engine.addSystem({ update(dt) {
			scenery.update(dt);
			radio.update(dt, controller, screen === 'playing' && captionIndex < run.log.length);
			if (captionIndex < run.log.length && screen !== 'pause' && screen !== 'map') {
				if (captionClock === 0) {
					audio.play('radio', { gain: .16 });
					audio.playTone({ freq: 545, freqEnd: 410, gain: .085, duration: .12 });
				}
				captionClock += dt;
				if (captionClock > Math.max(3, run.log[captionIndex].text.length / 19)) { captionIndex++; captionClock = 0; }
			}
			if (rain) rain.gain.gain.value += ((mood === 'rain' ? .062 : 0) - rain.gain.gain.value) * Math.min(1, dt * 1.8);
			if (screen === 'playing' && controller.onGround && controller.speedRatio > .2) {
				stride += dt * controller.speedRatio;
				if (stride > .39) { stride = 0; audio.play('step', { gain: .12 }); }
			}
			viewClock += dt;
			if (viewClock >= .08) { viewClock = 0; render(); }
			// A render frame can precede the next fixed step on high-refresh displays.
			if (!controller.enabled || engine.stats.simSteps > 0) input.endFrame();
		} }, 65);
		on(window, 'keydown', event => {
			if (!input.enabled || ui.savesOpen) return;
			if (event.repeat && !event.code.startsWith('Arrow')) return;
			if (event.code === 'Escape') {
				if (screen === 'map') map(); else if (screen === 'choice') setScreen('playing'); else if (screen === 'pause') resume(); else pause();
			} else if (event.code === 'KeyM') map();
			else if (event.code === 'KeyE' && screen === 'playing') interact();
			else if (screen === 'playing' && event.code.startsWith('Arrow')) event.preventDefault();
		});
		on(document, 'pointerlockchange', () => { if (!document.pointerLockElement) pause(); });
		on(window, 'blur', pause);
		on(document, 'visibilitychange', () => { if (document.hidden) pause(); });
		on(window, 'resize', resize);
		on(window, 'pagehide', event => { if (!event.persisted) dispose(); });
		spawn(); advanceScene('start'); setQuality(quality);
		if (test) window.__lastSignal = {
			dispose,
			graphics() {
				const gl = renderer.getContext();
				const valid = texture => gl.isTexture(renderer.properties.get(texture).__webglTexture ?? null);
				return {
					running: engine.running,
					environment: scene.environment.uuid,
					ibl: valid(scene.environment),
					sun: valid(rig.sun.shadow.map.depthTexture),
					reflection: valid(world.water.planarReflection.texture),
					error: gl.getError(),
				};
			},
			frame(dt, count, draw = true) {
				engine.renderOverride = draw ? null : () => {};
				try { for (let i = 0; i < count; i++) engine.frame(dt); }
				finally { engine.renderOverride = null; }
			},
			steer(x, z) { controller.yaw = Math.atan2(controller.feet.x - x, controller.feet.z - z); controller.pitch = 0; },
			snapshot: () => ({ phase: run.phase, screen, route: run.route, mark: run.mark, mood, weather: weather.mode,
				yaw: controller.yaw, pitch: controller.pitch, journal: run.journal.slice(), radio: captionIndex < run.log.length,
				gateGround: scenery.gateGround, loaded: !!world.streamer.getChunkAt(controller.feet.x, controller.feet.z),
				feet: controller.feet.toArray(), nearby: [...nearby], target: currentTarget(), detourReached, chunks: world.streamer.chunks.size,
				quality, reflections: world.water?.planarReflection?.enabled, audio: audio.ctx?.state }),
		};
		own(webglSession({
			engine, input, viewScene: radio.scene, onLost: pause,
			createLighting: () => TF.createEnvironmentLighting({ engine, sky: sky.sky, intensity: .31, size: 32, updateInterval: 3 }),
		})).start({ manual: test });
	} catch (error) {
		dispose();
		throw error;
	}
}

await mount();
