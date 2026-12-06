import * as THREE from 'three';
import * as TF from 'threeforge';
import { RUNES, SAVE_KEY, createRun, enterRune, defeatEnemy, claimRune, win, damage, tickRun, saveRun } from './state.js';

const $ = id => document.getElementById(id);
const testMode = new URLSearchParams(location.search).has('test');
const rng = TF.createPRNG(1903);
let stored = null;
try { stored = JSON.parse(localStorage.getItem(SAVE_KEY)); } catch { /* Storage may be unavailable. */ }
let run = createRun(stored);
let started = false, target = 0, toastTime = 0, uiTime = 0, swing = 0, timeTarget = 16.8, visualTime = 0;
const enemies = [], debris = [], shrines = [], lods = [];
const direction = new THREE.Vector3(), delta = new THREE.Vector3(), impulse = new THREE.Vector3();

// Engine / rendering. Every asset is generated locally.
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
$('world').append(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 0.12, 2600);
const engine = new TF.Engine({ renderer, scene, camera, profile: true });
const rig = TF.createLightRig({ scene, camera, moonShadow: true, time: 16.8, autoAdvance: false });
rig.cycle.autoAdvance = false;
const fog = new TF.FogManager({ scene, camera, sunCycle: rig.cycle, waterLevel: -7, distanceScale: 2.8 });
fog.setPreset('haze', true);
engine.addSystem(rig, -30);
engine.addSystem(fog, -25);
const post = new TF.PostPipeline({ renderer, scene, camera, fog,
	bloom: { enabled: true, threshold: 1.1, intensity: 0.3 },
	grade: { vignette: 0.24, saturation: 1.05, tint: 0xf4fff6 },
	ao: { samples: 8, lights: { hemi: rig.hemi, sun: rig.sun, moon: rig.moon } } });
post.attach(engine);
post.setGodRays(true);
const audio = new TF.AudioManager();
audio.setListener(camera);
engine.addSystem(audio, 100);
audio.setVolume(0.35);
const particles = new TF.ParticleManager({ scene, camera, fog, quality: 'medium' });
const lightning = new TF.DirectionalLight(0xc8dbff, 0);
scene.add(lightning);
const weather = new TF.WeatherManager({ particles, fog, camera, audio, waterLevel: -7, lightning });
engine.addSystem(particles, 25);
engine.addSystem(weather, -18);
const sky = TF.createSkySystem({ scene, camera, engine, fog, lights: rig, post, weather,
	look: 'coral-sunset', night: { enabled: true },
	sky: { radius: 1800, atmosphere: { enabled: true, turbidity: 2.5 }, moonPhase: { enabled: true }, sunset: { enabled: true }, starBrightness: 1.5 },
	clouds: { coverage: 0.55, variation: 0.85, massScale: 0.22, detail: 0.6, horizonBlur: 0.9, layers: [
		{ altitude: 550, thickness: 0.85, windMultiplier: 0.75, seed: 31 },
		{ altitude: 1350, thickness: 0.5, coverageMultiplier: 0.72, opacityMultiplier: 0.7, scaleMultiplier: 1.25, windMultiplier: 1.05, windDirectionOffset: 0.25, seed: 73 },
		{ altitude: 2700, thickness: 0.18, coverageMultiplier: 0.45, opacityMultiplier: 0.5, scaleMultiplier: 1.6, windMultiplier: 1.5, windDirectionOffset: -0.35, seed: 109 }
	] } });
timeTarget = TF.SKY_LOOK_PRESETS['coral-sunset'].time;
const polyClouds = new TF.CloudLayer({ style: 'lowpoly', radius: 1750, follow: camera,
	lowpoly: { count: 28, seed: 19 }, coverage: 0.35 });
polyClouds.bindSunCycle(rig.cycle);
polyClouds.shareSkyUniforms(sky.sky);
polyClouds.bindWeather(weather);
polyClouds.visible = false;
scene.add(polyClouds);
post.prepassExclude.push(polyClouds);
engine.addSystem({ update: dt => { if (polyClouds.visible) polyClouds.update(dt); } }, 6);
const physics = new TF.PhysicsWorld({ gravity: new THREE.Vector3(0, -20, 0), iterations: 8 });
engine.addSystem({ fixedUpdate: h => { if (run.phase === 'playing') physics.step(h); } }, -10);
const world = TF.createTerrainSystem({ scene, camera, engine, physics, fog, lights: rig,
	terrain: { seed: 19, amplitude: 16, scale: 0.009, ridgeMix: 0.12, waterLevel: -7,
		scatterWeights: { tree: 0.08, rock: 0.1, bush: 0.12, grass: 0.48, flower: 0.22 } },
	streamer: { chunkSize: 48, viewDistance: 3, workers: 2, budgetMs: 5 },
	edits: { cellSize: 2 }, collision: { cellSize: 2 }, splatmap: { textureSize: 32 },
	textures: { size: 64 }, material: { cloudShadows: { enabled: true, cloudLayer: sky.clouds, strength: 0.28 } },
	water: { size: 650, reflection: { enabled: true, resolutionScale: 0.25 }, refraction: { enabled: true }, colorDeep: 0x123e4d, colorShallow: 0x4da4a5 },
	details: { types: { tree: { density: 0.3, budget: 600 }, grass: { density: 0.65, budget: 9000 }, flower: { density: 0.45, budget: 3500, emissive: 0x122b23 } } }
});
world.editHeight(28, -30, 17, 9, 'lower');
weather.terrain = world.terrain;
const shore = TF.createShoreHeightTexture(world.terrain, { size: 128, worldSize: 320 });
world.water.setShoreHeightTexture(shore, { worldSize: 320, range: 10 });
const ground = (x, z) => world.groundHeight(x, z);
const lights = new TF.LightManager({ scene, camera, maxPointLights: 4, maxSpotLights: 1,
	pointShadowSlots: 1, spotShadowSlots: 0, shadowBudget: 1, shadowRate: 8 });
engine.addSystem(lights, 32);
TF.applyShadowQuality('medium', { rig, lights });
const emissive = new TF.EmissiveManager();
engine.addSystem(emissive, 20);
const floating = new TF.FloatingProps();
floating.attach(engine);
const culler = new TF.SceneCuller({ camera });
const occlusion = new TF.OcclusionCuller({ camera, gridWidth: 64, gridHeight: 36 });
engine.addSystem(culler, 60);
engine.addSystem(occlusion, 61);
const shadowHelper = new TF.SunShadowHelper(rig.sun);
shadowHelper.visible = false;
scene.add(shadowHelper);

function material(color) {
	const mat = TF.createStylizedMaterial({ color, steps: 4, rim: 0.2, flatShading: true });
	TF.installFogPatch(mat, fog);
	TF.installSunShadowPatch(mat);
	return mat;
}
function glow(color) {
	const mat = TF.createEmissiveMaterial({ color, intensity: 1.4, pulseSpeed: 1.8, pulseAmount: 0.2,
		map: TF.createEmissiveTexture('runes', 64), fresnel: { amount: 0.4 } });
	TF.installFogPatch(mat, fog);
	TF.installSunShadowPatch(mat);
	emissive.register(mat);
	return mat;
}
const stone = material(0x738984), darkStone = material(0x334e52), gold = material(0xd4b87b);
const mintGlow = glow(0x83e9cb), enemyGlow = glow(0xff796b);
const crystalGeometry = new THREE.OctahedronGeometry(0.9);
const enemyBVH = new TF.MeshBVH(crystalGeometry);
const ringGeometry = new THREE.TorusGeometry(2.2, 0.07, 5, 48);
const sparks = particles.createSystem({ capacity: 768, additive: true });
const motes = particles.createField({ mode: 'gpu-sprite', capacity: 1000, budget: 500, seed: 19,
	box: [80, 30, 80], color: new THREE.Color(0xa9f3cb), opacity: 0.45, size: [0.04, 0.1], fall: -0.12, sway: [0.25, 0.6], tile: 0, additive: true });
motes.setIntensity(0.6);
function burst(position, color = 0x9be6c6, count = 35) {
	sparks.burst({ position: position.clone(), life: { min: 0.3, max: 1.1 }, speed: { min: 1, max: 5 },
		size0: 0.16, size1: 0, color0: new THREE.Color(color), color1: new THREE.Color(color).multiplyScalar(0.3), gravityScale: 0.25 }, count);
}
function mesh(geometry, mat, position, parent = scene) {
	const obj = new THREE.Mesh(geometry, mat);
	if (position) obj.position.copy(position);
	obj.castShadow = obj.receiveShadow = true;
	parent.add(obj);
	return obj;
}
function pointLight(position, color, intensity = 35) {
	const light = new TF.PointLight(color, intensity, 18, 2, { castShadow: true });
	light.position.copy(position);
	lights.add(light, { range: 18, flicker: 'torch', shadow: true });
	return light;
}

// A monumental gate is the home landmark and the final objective.
const hubY = ground(0, 0);
const hub = new THREE.Group();
hub.position.set(0, hubY, 0);
scene.add(hub);
const gate = mesh(new THREE.TorusGeometry(4.5, 0.5, 6, 64), darkStone, new THREE.Vector3(0, 5.5, 0), hub);
const gateInner = mesh(new THREE.TorusGeometry(4.5, 0.055, 6, 64), mintGlow, new THREE.Vector3(0, 5.5, 0.5), hub);
for (const x of [-5, 5]) {
	mesh(new THREE.CylinderGeometry(0.8, 1.1, 9, 6), stone, new THREE.Vector3(x, 4.5, 0), hub);
	mesh(new THREE.ConeGeometry(1.15, 1.4, 6), gold, new THREE.Vector3(x, 9.7, 0), hub);
}
mesh(new THREE.CylinderGeometry(4.7, 5.5, 0.45, 12), darkStone, new THREE.Vector3(0, 0.2, 2), hub);
const heart = mesh(new THREE.OctahedronGeometry(1.2), mintGlow, new THREE.Vector3(0, hubY + 5.5, 0));
floating.add(heart, { amp: 0.35, freq: 0.6, rotSpeed: 0.3 });
pointLight(heart.position, 0x83e9cb, 90);
const beacon = new TF.SpotLight(0x99f8db, 120, 50, Math.PI / 6, 0.6);
beacon.position.set(0, hubY + 9, 2);
beacon.target.position.set(0, hubY, 8);
scene.add(beacon.target);
lights.add(beacon, { range: 50 });

for (let i = 0; i < RUNES.length; i++) {
	const spec = RUNES[i], y = ground(spec.x, spec.z);
	const group = new THREE.Group();
	group.position.set(spec.x, y, spec.z);
	scene.add(group);
	const mat = glow(spec.color);
	mesh(new THREE.CylinderGeometry(2.5, 3, 0.6, 8), darkStone, new THREE.Vector3(0, 0.15, 0), group);
	mesh(new THREE.CylinderGeometry(0.8, 1.2, 1.5, 6), stone, new THREE.Vector3(0, 0.85, 0), group);
	const crystal = mesh(crystalGeometry, mat, new THREE.Vector3(spec.x, y + 3, spec.z));
	crystal.scale.set(1, 1.8, 1);
	floating.add(crystal, { amp: 0.25, freq: 0.7, phase: i, rotSpeed: 0.4 });
	const ring = mesh(ringGeometry, mat, new THREE.Vector3(0, 3, 0), group);
	ring.rotation.x = Math.PI / 2.5;
	const ray = mesh(new THREE.CylinderGeometry(0.025, 0.12, 38, 6), new THREE.MeshBasicMaterial({ color: spec.color, transparent: true, opacity: 0.4, depthWrite: false }), new THREE.Vector3(0, 21, 0), group);
	ray.castShadow = false;
	pointLight(crystal.position, spec.color);
	shrines.push({ group, crystal, ring, mat, ray });
	// Ruins use static batching; scenery uses dithered LOD and BVH frustum culling.
	const columns = [];
	for (let j = 0; j < 6; j++) {
		const a = j / 6 * Math.PI * 2;
		const x = spec.x + Math.cos(a) * 6.5, z = spec.z + Math.sin(a) * 6.5;
		const height = 2 + rng() * 4;
		columns.push({ geometry: new THREE.CylinderGeometry(0.45, 0.7, height, 5), matrix: new THREE.Matrix4().makeTranslation(x, ground(x, z) + height / 2, z) });
	}
	for (const geometry of TF.StaticBatcher.mergeGeometries(columns)) {
		const ruin = mesh(geometry, stone);
		ruin.updateMatrixWorld(true);
		culler.add(ruin);
		occlusion.addOccluder(ruin);
	}
	for (const item of columns) item.geometry.dispose();
}
const decoration = new TF.CullGroup();
scene.add(decoration);
const pickups = new TF.InstancedBatcher({ geometry: new THREE.OctahedronGeometry(0.17), material: mintGlow, parent: decoration, pageSize: 128 });
for (let i = 0; i < 100; i++) {
	const a = rng() * Math.PI * 2, r = 12 + rng() * 90, x = Math.cos(a) * r, z = Math.sin(a) * r;
	pickups.add(new THREE.Matrix4().makeTranslation(x, ground(x, z) + 0.4, z));
}
pickups.flush();
const rockGeometry = TF.createRockGeometry({ seed: 11, radius: 1.2, detail: 1 });
const rockMat = TF.cloneMaterialPatched(stone);
rockMat.vertexColors = true;
for (let i = 0; i < 12; i++) {
	const a = i / 12 * Math.PI * 2, r = 90 + rng() * 35;
	const x = Math.cos(a) * r, z = Math.sin(a) * r;
	const lod = new TF.LODGroup({ camera, dither: true, radius: 4 });
	lod.addLevel(new THREE.Mesh(rockGeometry, TF.cloneMaterialPatched(rockMat)), 0);
	lod.addLevel(new THREE.Mesh(new THREE.IcosahedronGeometry(1.2, 0), TF.cloneMaterialPatched(stone)), 55);
	lod.position.set(x, ground(x, z) + 1, z);
	lod.scale.set(3, 3.5, 3);
	scene.add(lod);
	lods.push(lod);
	occlusion.addOccludee(lod);
}
const swords = TF.scatterProps({ geometry: TF.createSwordGeometry(), material: material(0xa9c3b6), count: 18, seed: 29,
	radius: 120, scale: [3, 6], heightFn: (x, z, s) => ground(x, z) + s * 0.65, baseRotation: [Math.PI, 0, 0], tiltMax: 0.25 });
scene.add(swords.group);
for (let i = 0; i < 14; i++) {
	const spec = RUNES[i % 5], x = spec.x + 7 + rng() * 3, z = spec.z + (rng() - 0.5) * 9;
	const sphere = i % 2 === 0;
	const body = physics.addBody({ shape: sphere ? 'sphere' : 'box', mass: 1, radius: 0.6,
		halfExtents: new THREE.Vector3(0.55, 0.55, 0.55), position: new THREE.Vector3(x, ground(x, z) + 3, z), restitution: 0.4 });
	const obj = mesh(sphere ? new THREE.IcosahedronGeometry(0.6, 1) : new THREE.BoxGeometry(1.1, 1.1, 1.1), sphere ? gold : darkStone, body.position);
	post.trackObject(obj);
	debris.push({ body, mesh: obj, spawn: body.position.clone() });
}

// First-person control, viewmodel and gamepad bindings.
const input = new TF.InputManager(renderer.domElement);
input.connect();
input.bind('attack', 'Mouse0', 'Gamepad7', 'KeyJ');
input.bind('bolt', 'Mouse2', 'Gamepad6');
input.bind('pulse', 'KeyQ', 'Gamepad1');
input.bind('use', 'KeyE', 'Gamepad2');
input.bind('map', 'KeyM', 'Gamepad8');
input.bind('pause', 'Escape', 'Gamepad9');
const gamepadKeys = new Set();
const controllerInput = {
	get enabled() { return input.enabled; }, get pointerLocked() { return input.pointerLocked; },
	isKeyDown: code => input.isKeyDown(code) || gamepadKeys.has(code),
	consumeMouseDelta: out => input.consumeMouseDelta(out),
	lockPointer: () => input.lockPointer(), unlockPointer: () => input.unlockPointer()
};
const ctl = new TF.FirstPersonController({ camera, input: controllerInput, speed: 6.5, sprintSpeed: 11, jumpSpeed: 6,
	groundFn: (x, z) => Math.max(ground(x, z), world.waterHeightAt(x, z) - (input.isKeyDown('KeyC') ? 3.5 : 1.2)) });
ctl.attach(engine, -5);
ctl.enabled = false;
const vm = new TF.ViewModel({ camera });
const bladeMat = TF.createStylizedMaterial({ color: 0xffffff, steps: 4, rim: 0.4 });
bladeMat.vertexColors = true;
const fist = new THREE.Mesh(TF.createFistGeometry({ cuffColor: 0x345f56 }), bladeMat);
fist.add(new THREE.Mesh(TF.createSwordGeometry({ bladeLength: 1, bladeColor: 0xb9f9dd }), bladeMat));
vm.add(fist, { offset: { x: 0.37, y: -0.4, z: -0.7 }, rotation: { x: 0.2, y: -0.4, z: -0.1 } });
vm.scene.add(new THREE.HemisphereLight(0xdcffe9, 0x304a5c, 2.5));
vm.attach(engine);
vm.visible = false;
const hud = new TF.Hud({ title: '', hints: [], crosshair: false });
hud.setPrompt('');

function toast(text) { $('toast').textContent = text; toastTime = 3.5; }
function tone(freq, position, gain = 0.12) { audio.playTone({ freq, freqEnd: freq * 0.6, duration: 0.25, gain, position }); }
function persist() {
	try { localStorage.setItem(SAVE_KEY, JSON.stringify(saveRun(run))); }
	catch { $('save-note').textContent = 'Хранилище недоступно: прогресс сохранится только до закрытия страницы.'; }
}
function clearEnemies() {
	for (const enemy of enemies) { physics.removeBody(enemy.body); scene.remove(enemy.mesh); post.untrackObject(enemy.mesh); }
	enemies.length = 0;
}
function spawnGuardians(index) {
	const rune = RUNES[index];
	for (let i = 0; i < rune.enemies; i++) {
		const a = i / rune.enemies * Math.PI * 2;
		const x = rune.x + Math.cos(a) * 7, z = rune.z + Math.sin(a) * 7;
		const body = physics.addBody({ shape: 'sphere', radius: 0.85, mass: 2, friction: 0.2,
			position: new THREE.Vector3(x, ground(x, z) + 1.5, z), restitution: 0.15 });
		const obj = mesh(crystalGeometry, enemyGlow, body.position);
		obj.scale.setScalar(1.15);
		post.trackObject(obj);
		enemies.push({ body, mesh: obj, hp: 3, stun: 0, phase: i });
		burst(body.position, rune.color);
	}
	tone(120, shrines[index].crystal.position);
	toast(`${rune.name}: стражи пробудились. ЛКМ — меч, Q — импульс.`);
}
function hitEnemy(enemy, power) {
	if (enemy.hp <= 0) return;
	enemy.hp -= power;
	enemy.stun = 0.6;
	impulse.subVectors(enemy.body.position, ctl.feet).setY(0.7).normalize().multiplyScalar(12);
	enemy.body.applyImpulse(impulse);
	burst(enemy.body.position, 0xffa17a, 24);
	emissive.flash(enemyGlow, 3, 0.15);
	tone(180, enemy.body.position);
	if (enemy.hp <= 0) {
		defeatEnemy(run);
		physics.removeBody(enemy.body);
		scene.remove(enemy.mesh);
		post.untrackObject(enemy.mesh);
		run.energy = Math.min(100, run.energy + 14);
		if (run.remaining === 0) toast('Святилище свободно. Подойдите к руне и нажмите E.');
	}
}
function attack(ranged = false) {
	if (run.phase !== 'playing' || run.attackCooldown > 0 || (ranged && run.energy < 12)) return false;
	run.attackCooldown = ranged ? 0.5 : 0.36;
	if (ranged) run.energy -= 12;
	swing = 0.3;
	camera.getWorldDirection(direction);
	tone(ranged ? 650 : 220, undefined, 0.06);
	if (ranged) {
		let nearest = null, distance = 38;
		for (const enemy of enemies) {
			if (enemy.hp <= 0) continue;
			enemy.mesh.updateMatrixWorld(true);
			const hit = TF.raycastMesh(enemy.mesh, enemyBVH, camera.position, direction, distance);
			if (hit) { nearest = enemy; distance = hit.distance; }
		}
		if (nearest) hitEnemy(nearest, 1);
		burst(delta.copy(camera.position).addScaledVector(direction, nearest ? distance : 12), 0x9be6c6, 15);
	} else {
		for (const enemy of enemies) {
			if (enemy.hp <= 0) continue;
			delta.subVectors(enemy.body.position, camera.position);
			if (delta.length() < 5.5 && delta.normalize().dot(direction) > 0.4) hitEnemy(enemy, 1);
		}
	}
	const hit = physics.raycast(camera.position, direction, ranged ? 38 : 5.5);
	if (hit) hit.body.applyImpulse(impulse.copy(direction).multiplyScalar(12));
	return true;
}
function pulse() {
	if (run.phase !== 'playing' || run.energy < 35 || run.pulseCooldown > 0) return false;
	run.energy -= 35;
	run.pulseCooldown = 3;
	physics.explode(ctl.feet, 11, 22);
	for (const enemy of enemies) if (enemy.hp > 0 && enemy.body.position.distanceTo(ctl.feet) < 11) hitEnemy(enemy, 2);
	// Keep shrine foundations and the home gate stable; deform the battlefield.
	if (Math.hypot(ctl.feet.x, ctl.feet.z) > 12 && RUNES.every(r => Math.hypot(r.x - ctl.feet.x, r.z - ctl.feet.z) > 7)) {
		world.editHeight(ctl.feet.x, ctl.feet.z, 5, 0.65, 'lower');
	}
	burst(camera.position, 0x9be6c6, 100);
	emissive.flash(mintGlow, 6, 0.4);
	tone(70, undefined, 0.3);
	return true;
}
function interact() {
	if (run.phase !== 'playing') return false;
	const index = run.active;
	if (index >= 0 && Math.hypot(ctl.feet.x - RUNES[index].x, ctl.feet.z - RUNES[index].z) < 5 && claimRune(run, index)) {
		clearEnemies();
		burst(shrines[index].crystal.position, RUNES[index].color, 90);
		emissive.fadeIntensity(shrines[index].mat, 4, 0.7);
		tone(880, shrines[index].crystal.position, 0.25);
		persist();
		target = RUNES.findIndex((r, i) => !run.claimed.includes(i));
		toast(run.claimed.length === 5 ? 'Все руны собраны. Вернитесь к Кузне!' : `Руна ${RUNES[index].element} восстановлена. Прогресс сохранён.`);
		updateUI();
		return true;
	}
	if (Math.hypot(ctl.feet.x, ctl.feet.z) < 7 && win(run)) {
		timeTarget = 9;
		weather.setMode('clear');
		burst(heart.position, 0xffe3a0, 200);
		emissive.fadeIntensity(mintGlow, 5, 1);
		tone(1100, undefined, 0.25);
		showMenu('won');
		return true;
	}
	return false;
}
function start(reset = false) {
	if (reset || run.phase === 'dead' || run.phase === 'won') {
		clearEnemies();
		run = createRun(reset ? null : saveRun(run));
		world.clearEdits();
		world.editHeight(28, -30, 17, 9, 'lower');
		for (const item of debris) { item.body.position.copy(item.spawn); item.body.velocity.set(0, 0, 0); item.body.sleeping = false; }
		for (const shrine of shrines) emissive.setIntensity(shrine.mat, 1.4);
		started = false;
		if (reset) persist();
	}
	if (!started) {
		ctl.teleport(0, ground(0, 16), 16);
		ctl.yaw = 0;
		ctl.pitch = -0.06;
		target = RUNES.findIndex((r, i) => !run.claimed.includes(i));
		started = true;
	}
	run.phase = 'playing';
	ctl.enabled = true;
	input.setEnabled(true);
	vm.visible = true;
	hud.setCrosshair(true);
	hud.setPrompt('');
	$('menu').hidden = true;
	$('map-panel').hidden = true;
	$('game-hud').hidden = false;
	document.body.classList.add('playing');
	post.resetHistory();
	try { audio.unlock(); } catch { /* The game also runs without audio. */ }
	if (!testMode) ctl.lock();
	updateUI();
}
function showMenu(phase = 'paused') {
	run.phase = phase;
	ctl.enabled = false;
	input.setEnabled(false);
	ctl.unlock();
	hud.setCrosshair(false);
	hud.setPrompt('');
	$('map-panel').hidden = true;
	$('menu').hidden = false;
	$('game-hud').hidden = true;
	document.body.classList.remove('playing');
	$('start').textContent = phase === 'dead' ? 'Вернуться к сохранённым рунам ↗' : phase === 'won' ? 'Ещё одна экспедиция ↗' : 'Продолжить путь ↗';
	$('menu-description').textContent = phase === 'won'
		? `Кузня вновь горит. Пять рун восстановлены за ${Math.floor(run.elapsed / 60)} мин ${Math.floor(run.elapsed % 60)} с. Стражей побеждено: ${run.kills}.`
		: phase === 'dead' ? 'Свет погас, но восстановленные руны помнят вас. Вернитесь к Кузне и завершите путь.' : 'Экспедиция приостановлена. Долина ждёт вашего возвращения.';
	$('continue').hidden = true;
	$('restart').hidden = false;
	updateUI();
}
function toggleMap() {
	if (!['playing', 'map'].includes(run.phase)) return;
	if (run.phase === 'map') { start(); return; }
	run.phase = 'map';
	ctl.enabled = false;
	input.setEnabled(false);
	ctl.unlock();
	$('map-panel').hidden = false;
	hud.setCrosshair(false);
	hud.setPrompt('');
	drawMap($('map'));
}

// Map, objectives and checkpoint UI.
const icons = ['♧', '◈', '△', '❄', 'ϟ'];
RUNES.forEach((r, i) => {
	const color = '#' + r.color.toString(16).padStart(6, '0');
	$('rune-list').insertAdjacentHTML('beforeend', `<div class="rune-row"><span class="rune-icon" style="color:${color}">${icons[i]}</span><div><strong>${r.name}</strong><small>${r.element.toUpperCase()}</small></div><span id="rune-status-${i}" class="number">0${i + 1}</span></div>`);
	$('rune-dots').insertAdjacentHTML('beforeend', `<span id="dot-${i}" style="color:${color}">◆</span>`);
	const button = document.createElement('button');
	button.textContent = r.name;
	button.onclick = () => { target = i; toggleMap(); toast(`Путевая метка: ${r.name}`); };
	$('map-targets').append(button);
});
function drawMap(canvas) {
	const ctx = canvas.getContext('2d'), w = canvas.width, half = w / 2, scale = w / 240;
	ctx.clearRect(0, 0, w, w);
	ctx.fillStyle = '#102a30'; ctx.fillRect(0, 0, w, w);
	ctx.strokeStyle = '#9be6c619'; ctx.lineWidth = 1;
	for (let i = 0; i < w; i += w / 8) { ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, w); ctx.moveTo(0, i); ctx.lineTo(w, i); ctx.stroke(); }
	ctx.fillStyle = '#295d69'; ctx.beginPath(); ctx.ellipse(half + 28 * scale, half - 30 * scale, 17 * scale, 14 * scale, 0, 0, Math.PI * 2); ctx.fill();
	const point = (x, z, size, color) => { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(half + x * scale, half + z * scale, size, 0, Math.PI * 2); ctx.fill(); };
	ctx.strokeStyle = '#9be6c658';
	ctx.beginPath(); ctx.arc(half, half, 80 * scale, 0, Math.PI * 2); ctx.stroke();
	ctx.fillStyle = '#f3d6a0'; ctx.font = `${w > 200 ? 24 : 16}px Georgia`; ctx.textAlign = 'center'; ctx.fillText('◇', half, half + 5);
	RUNES.forEach((r, i) => {
		point(r.x, r.z, w > 200 ? 7 : 4, run.claimed.includes(i) ? '#e9f9e7' : '#' + r.color.toString(16));
		if (i === target) { ctx.strokeStyle = '#ffffff90'; ctx.beginPath(); ctx.arc(half + r.x * scale, half + r.z * scale, w > 200 ? 13 : 8, 0, Math.PI * 2); ctx.stroke(); }
		if (w > 200) { ctx.fillStyle = '#d3e5de'; ctx.font = '12px Arial'; ctx.fillText(r.name, half + r.x * scale, half + r.z * scale + 25); }
	});
	for (const e of enemies) if (e.hp > 0) point(e.body.position.x, e.body.position.z, 3, '#ff7c71');
	const px = half + ctl.feet.x * scale, pz = half + ctl.feet.z * scale;
	ctx.save(); ctx.translate(px, pz); ctx.rotate(-ctl.yaw); ctx.fillStyle = '#a9f9ce'; ctx.beginPath(); ctx.moveTo(0, -8); ctx.lineTo(5, 6); ctx.lineTo(0, 3); ctx.lineTo(-5, 6); ctx.closePath(); ctx.fill(); ctx.restore();
	ctx.fillStyle = '#a8c6bd'; ctx.font = '10px Arial'; ctx.fillText('N', half, 13);
}
function updateUI() {
	for (let i = 0; i < 5; i++) {
		const claimed = run.claimed.includes(i);
		$('dot-' + i).classList.toggle('claimed', claimed);
		$('rune-status-' + i).textContent = claimed ? '✓' : `0${i + 1}`;
		shrines[i].ray.visible = !claimed;
	}
	$('health-label').textContent = Math.ceil(run.health);
	$('energy-label').textContent = Math.floor(run.energy);
	$('health-bar').style.width = run.health + '%';
	$('energy-bar').style.width = run.energy + '%';
	$('pulse-label').innerHTML = `<kbd>Q</kbd> ${run.pulseCooldown > 0 ? run.pulseCooldown.toFixed(1) + ' с' : 'Импульс'}`;
	const active = run.active >= 0;
	$('objective').textContent = run.claimed.length === 5 ? 'Вернитесь к Кузне' : active ? RUNES[run.active].name : `Пробудите пять рун · ${run.claimed.length}/5`;
	$('objective-detail').textContent = active ? run.remaining > 0 ? `Победите стражей: осталось ${run.remaining}` : 'Подойдите к кристаллу и нажмите E' : run.claimed.length === 5 ? 'Нажмите E у центральных врат' : 'Следуйте за лучами света или откройте карту [M]';
	let prompt = '';
	if (active && run.remaining === 0 && Math.hypot(ctl.feet.x - RUNES[run.active].x, ctl.feet.z - RUNES[run.active].z) < 5) prompt = '[ E ] Восстановить руну';
	if (Math.hypot(ctl.feet.x, ctl.feet.z) < 7) prompt = run.claimed.length === 5 ? '[ E ] Разжечь Кузню' : `Кузне нужны все пять рун · ${run.claimed.length}/5`;
	hud.setPrompt(run.phase === 'playing' ? prompt : '');
	const destination = target >= 0 ? RUNES[target] : { x: 0, z: 0, name: 'Кузня' };
	const distance = Math.hypot(destination.x - ctl.feet.x, destination.z - ctl.feet.z);
	$('target-marker').textContent = `◇ ${destination.name} · ${Math.round(distance)} м`;
	$('biome').textContent = active ? RUNES[run.active].element.toUpperCase() : 'ДОЛИНА КУЗНИ';
	drawMap($('radar'));
	if ($('debug').checked) $('stats').textContent = `THREEFORGE / ${rig.cycle.timeString}\n${Math.round(engine.stats?.fps || 0)} FPS · ${renderer.info.render.calls} calls\n${physics.bodies.length} тел · ${enemies.filter(e => e.hp > 0).length} стражей\n${world.streamer.chunks.size} чанков · ${post.stats.passes} проходов\nРуны ${run.claimed.length}/5 · ${weather.modeLabel}`;
}

// Gameplay runs only while playing; the menu keeps a live view of the world.
engine.addSystem({ fixedUpdate: h => {
	if (run.phase !== 'playing') return;
	for (const enemy of enemies) {
		if (enemy.hp <= 0) continue;
		enemy.stun = Math.max(0, enemy.stun - h);
		if (enemy.stun > 0) continue;
		delta.subVectors(ctl.feet, enemy.body.position).setY(0);
		const distance = delta.length();
		if (distance > 1.8) {
			delta.normalize().multiplyScalar(2.4 + run.claimed.length * 0.2);
			enemy.body.velocity.x += (delta.x - enemy.body.velocity.x) * Math.min(1, h * 5);
			enemy.body.velocity.z += (delta.z - enemy.body.velocity.z) * Math.min(1, h * 5);
			enemy.body.sleeping = false;
		}
		if (distance < 2.3 && Math.abs(enemy.body.position.y - ctl.feet.y) < 3 && damage(run, 12)) {
			tone(85, undefined, 0.15);
			if (run.phase === 'dead') showMenu('dead');
		}
	}
} }, -15);
engine.addSystem({ update: dt => {
	visualTime += dt;
	tickRun(run, dt);
	toastTime = Math.max(0, toastTime - dt);
	$('toast').style.opacity = toastTime > 0 ? 1 : 0;
	$('damage').style.opacity = run.phase === 'playing' ? Math.max(0, run.hurtCooldown - 0.4) : 0;
	if (run.phase === 'playing') {
		if (input.isDown('attack')) attack();
		if (input.isDown('bolt')) attack(true);
		if (input.isPressed('pulse')) pulse();
		if (input.isPressed('use')) interact();
		if (input.isPressed('map')) toggleMap();
		if (input.isPressed('pause')) showMenu();
		if (run.active === -1) {
			const index = RUNES.findIndex((r, i) => !run.claimed.includes(i) && Math.hypot(ctl.feet.x - r.x, ctl.feet.z - r.z) < 18);
			if (index >= 0 && enterRune(run, index)) {
				target = index; weather.setMode(RUNES[index].weather); timeTarget = RUNES[index].time; spawnGuardians(index);
			}
		}
		if (run.active >= 0 && Math.hypot(ctl.feet.x - RUNES[run.active].x, ctl.feet.z - RUNES[run.active].z) > 65) {
			clearEnemies(); run.active = -1; run.remaining = 0; toast('Стражи вернулись к святилищу. Можно попробовать снова.');
		}
		if (Math.hypot(ctl.feet.x, ctl.feet.z) > 145) { ctl.teleport(0, ground(0, 16), 16); post.resetHistory(); toast('Туман вернул вас к Кузне.'); }
		if (camera.position.y < world.waterLevel - 0.3 && damage(run, 4)) {
			toast('Под водой! Отпустите C, чтобы всплыть.');
			if (run.phase === 'dead') showMenu('dead');
		}
	} else if (!started) {
		camera.position.set(17 + Math.sin(visualTime * 0.035) * 2, hubY + 11, 29);
		camera.lookAt(0, hubY + 5, -7);
	}
	if (sky.getState().transition === 1) rig.setTime(rig.cycle.time + (timeTarget - rig.cycle.time) * Math.min(1, dt * 0.2));
	polyClouds.shareSkyUniforms(sky.sky);
	world.material.tfTerrain.setCloudShadow({ dir: rig.cycle.sunDirection });
	for (const item of debris) item.mesh.position.copy(item.body.position);
	for (const enemy of enemies) if (enemy.hp > 0) { enemy.mesh.position.copy(enemy.body.position); enemy.mesh.rotation.y += dt; }
	for (const shrine of shrines) shrine.ring.rotation.z += dt * 0.22;
	for (const lod of lods) lod.update(dt);
	gateInner.rotation.z += dt * 0.07;
	if (shadowHelper.visible) shadowHelper.update();
	uiTime += dt;
	if (uiTime > 0.12) { updateUI(); uiTime = 0; }
} }, 40);
engine.addSystem({ update: dt => {
	vm.update(dt, ctl);
	swing = Math.max(0, swing - dt);
	fist.rotation.z = Math.sin(swing / 0.3 * Math.PI) * -1.4;
	fist.rotation.x = Math.sin(swing / 0.3 * Math.PI) * -0.4;
	input.endFrame();
} }, 55);

// Gamepad movement uses the same FirstPersonController as keyboard movement.
engine.addSystem({ update: dt => {
	gamepadKeys.clear();
	if (run.phase !== 'playing') return;
	const pad = input.gamepad();
	if (!pad) return;
	const ax = pad.axes[0] || 0, az = pad.axes[1] || 0;
	for (const [code, held] of [['KeyA', ax < -0.2], ['KeyD', ax > 0.2], ['KeyW', az < -0.2], ['KeyS', az > 0.2], ['Space', pad.buttons[0]?.pressed], ['ShiftRight', pad.buttons[10]?.pressed]]) {
		if (held) gamepadKeys.add(code);
	}
	ctl.yaw -= Math.abs(pad.axes[2] || 0) > 0.15 ? pad.axes[2] * dt * 2 : 0;
	ctl.pitch = THREE.MathUtils.clamp(ctl.pitch - (Math.abs(pad.axes[3] || 0) > 0.15 ? pad.axes[3] * dt * 1.5 : 0), -1.45, 1.45);
} }, -6);

$('start').onclick = () => start(run.phase === 'won');
$('continue').onclick = () => start();
$('restart').onclick = () => start(true);
$('menu-button').onclick = () => { if (run.phase === 'playing' || run.phase === 'map') showMenu(); };
$('close-map').onclick = toggleMap;
$('volume').oninput = event => audio.setVolume(Number(event.target.value) / 100);
$('look').onchange = event => {
	sky.setLook(event.target.value, {}, { duration: 3 });
	polyClouds.shareSkyUniforms(sky.sky);
	timeTarget = TF.SKY_LOOK_PRESETS[event.target.value].time;
};
function mixAtmosphere() {
	const a = $('look').value, b = $('look-to').value, t = Number($('look-mix').value) / 100;
	sky.blendLooks(a, b, t, { duration: 0.4 });
	const from = TF.SKY_LOOK_PRESETS[a].time, to = TF.SKY_LOOK_PRESETS[b].time;
	timeTarget = ((from + (((to - from + 36) % 24) - 12) * t) % 24 + 24) % 24;
}
$('look-mix').oninput = mixAtmosphere;
$('look-to').onchange = mixAtmosphere;
$('aa').onchange = event => { post.fxaa = event.target.value === 'fxaa'; post.setTAA({ enabled: event.target.value === 'taa', velocityPass: true }); post.resetHistory(); };
$('clouds').onchange = event => {
	const lowpoly = event.target.value === 'lowpoly';
	polyClouds.visible = lowpoly;
	for (const layer of sky.cloudLayers) layer.visible = !lowpoly;
	world.material.tfTerrain.setCloudShadow({ strength: lowpoly ? 0 : 0.28 });
	post.resetHistory();
};
$('quality').onchange = event => {
	const value = event.target.value, low = value === 'low', high = value === 'high';
	renderer.setPixelRatio(Math.min(devicePixelRatio, low ? 1 : high ? 2 : 1.5));
	renderer.setSize(innerWidth, innerHeight);
	TF.applyShadowQuality(low ? 'low' : high ? 'high' : 'medium', { rig, lights });
	post.setAO({ enabled: !low, samples: high ? 16 : 8 });
	post.setQuality(high ? 'high' : 'fast');
	post.setGodRays(!low);
	world.water.planarReflection.enabled = !low;
	particles.setQuality(low ? 'low' : high ? 'high' : 'medium');
	resize();
};
$('debug').onchange = event => { shadowHelper.visible = event.target.checked; $('stats').hidden = !event.target.checked; };
document.addEventListener('pointerlockchange', () => {
	if (!document.pointerLockElement && run.phase === 'playing' && !testMode) showMenu();
});
document.addEventListener('pointerlockerror', () => {
	toast('Захват мыши недоступен. Используйте стрелки для обзора.');
});
document.addEventListener('keydown', event => {
	if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.code) && run.phase === 'playing') event.preventDefault();
	if (run.phase === 'map' && (event.code === 'KeyM' || event.code === 'Escape')) { event.preventDefault(); event.stopPropagation(); toggleMap(); }
});
engine.addSystem({ update: dt => {
	if (run.phase !== 'playing') return;
	ctl.yaw += ((input.isKeyDown('ArrowLeft') ? 1 : 0) - (input.isKeyDown('ArrowRight') ? 1 : 0)) * dt * 1.8;
	ctl.pitch = THREE.MathUtils.clamp(ctl.pitch + ((input.isKeyDown('ArrowUp') ? 1 : 0) - (input.isKeyDown('ArrowDown') ? 1 : 0)) * dt, -1.45, 1.45);
} }, -7);
window.addEventListener('blur', () => { if (run.phase === 'playing') showMenu(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && run.phase === 'playing') showMenu(); });
renderer.domElement.addEventListener('contextmenu', event => event.preventDefault());
renderer.domElement.addEventListener('webglcontextlost', event => {
	event.preventDefault(); engine.stop(); showMenu(); $('start').disabled = true;
	$('fatal').hidden = false; $('fatal').textContent = 'Графический контекст потерян. Обновите страницу — собранные руны сохранены.';
});
function resize() {
	camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
	renderer.setSize(innerWidth, innerHeight); post.setSize(renderer.domElement.width, renderer.domElement.height); post.resetHistory();
}
addEventListener('resize', resize);
engine.start();
updateUI();
$('start').disabled = false;
$('start').textContent = run.claimed.length ? 'Продолжить экспедицию ↗' : 'Войти в долину ↗';
$('restart').hidden = run.claimed.length === 0;
$('loading').textContent = 'МИР ГОТОВ · SEED 19';
window.__ready = true;
window.__echoForge = { snapshot: () => ({ ...run, position: ctl.feet.toArray(), chunks: world.streamer.chunks.size }) };
if (testMode) Object.assign(window.__echoForge, { engine, renderer, scene, camera, world, rig, weather, post, physics, ctl, enemies, shrines,
	start, attack, pulse, interact, showMenu, toggleMap, getRun: () => run,
	teleport(x, z) { ctl.teleport(x, ground(x, z), z); ctl.update(0); post.resetHistory(); } });
