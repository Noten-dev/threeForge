import * as THREE from 'three';
import * as TF from 'threeforge';
import { createApiExplorer } from './forge-showcase/api-explorer.js';

// ---------------------------------------------------------------- URL / shot
const params = new URLSearchParams(location.search);
const SHOT = params.get('shot') === '1';
const CAM_PARAM = params.get('cam');
const CAM_MODE = CAM_PARAM === 'wide' || CAM_PARAM === 'close' ? CAM_PARAM : null;
const ZONE_PARAM = params.get('zone');

// Все зоны строятся в одной сцене. Ошибки импорта/сборки доступны
// в __showcase.errors и не позволяют выставить __ready=true.
const zoneErrors = [];
const ZONE_MODULES = [
	'./forge-showcase/zones/core.js',
	'./forge-showcase/zones/lighting.js',
	'./forge-showcase/zones/weather.js',
	'./forge-showcase/zones/physics.js',
	'./forge-showcase/zones/props.js',
	'./forge-showcase/zones/lab.js'
];

// ---------------------------------------------------------------- renderer
const renderer = new THREE.WebGLRenderer({
	antialias: false,
	powerPreference: 'high-performance'
});
renderer.shadowMap.enabled = true;
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 5000);
camera.position.set(0, 12, 30);

// ---------------------------------------------------------------- свет
const rig = TF.createLightRig({ scene, camera, moonShadow: true });
rig.setTime(10);
rig.cycle.autoAdvance = false; // временем управляет UI

// ---------------------------------------------------------------- туман
const fog = new TF.FogManager({ scene, waterLevel: 0 });
fog.camera = camera;
fog.sunCycle = rig.cycle;
fog.uniforms.tfFogSunDir.value = rig.cycle.sunDirection;
fog.baseColor = new THREE.Color(0x0c1220);
fog.setPreset('haze');

// ---------------------------------------------------------------- движок
const engine = new TF.Engine({ renderer, scene, camera, profile: true });
engine.addSystem(rig, -20);
engine.addSystem(fog, -15);

// ---------------------------------------------------------------- постобработка
const post = new TF.PostPipeline({
	renderer, scene, camera, fog,
	bloom: { enabled: true, threshold: 1.05, intensity: 0.42 },
	grade: { vignette: 0.34, saturation: 1.1, tint: 0xc9d2ff },
	ao: { lights: { hemi: rig.hemi, sun: rig.sun, moon: rig.moon } }
});
post.attach(engine);

// ---------------------------------------------------------------- физика
const physics = new TF.PhysicsWorld({
	gravity: new THREE.Vector3(0, -25, 0),
	iterations: 12,
	recordContacts: true
});
engine.addSystem({ fixedUpdate: h => physics.step(h) }, -10);

// ---------------------------------------------------------------- частицы / погода
const particles = new TF.ParticleManager({ scene, camera, fog });
engine.addSystem(particles);

const weather = new TF.WeatherManager({ particles, fog, camera, waterLevel: 0, splashes: true });
engine.addSystem(weather, -1);
weather.setMode('clear');

// ---------------------------------------------------------------- террейн
const world = TF.createTerrainSystem({
	scene, camera, engine, physics, fog, lights: rig,
	edits: { cellSize: 2 },
	collision: { cellSize: 2 },
	splatmap: { textureSize: 64 },
	terrain: {
		seed: 7,
		amplitude: 46,
		scale: 0.004,
		octaves: 5,
		ridgeMix: 0.32,
		waterLevel: -6,
		scatterWeights: { tree: 0.02, rock: 0.06, bush: 0.06, grass: 0.44, flower: 0.42 }
	},
	streamer: { chunkSize: 64, viewDistance: 5, workers: 2, budgetMs: 6 },
	water: { size: 1100 },
	details: {
		types: { flower: { density: 1.6, budget: 26000, emissive: 0x39325a } }
	}
});

// ---------------------------------------------------------------- вода
// Погода создаётся раньше террейна: выравниваем уровень воды по миру, иначе
// брызги/подводные проверки считаются от y=0, а вода в мире на -6.
weather.waterLevel = world.waterLevel;
weather.setGround((x, z) => world.groundHeight(x, z));

// ---------------------------------------------------------------- небо
const sky = TF.createSkySystem({
	scene, camera, engine, fog, lights: rig, weather, post,
	water: world.water,
	sky: { radius: 2400, atmosphere: { enabled: true, scatterIntensity: 0.3 }, moonPhase: { enabled: true } },
	clouds: { coverage: 0.35, castShadows: true, streaks: { enabled: true, stretch: 1, detail: 1 },
		layers: [{}, { altitude: 2500, seed: 17, coverageMultiplier: 0.4, opacityMultiplier: 0.45 }] }
});

// ---------------------------------------------------------------- световые слоты
const lights = new TF.LightManager({
	scene, camera,
	maxPointLights: 8,
	pointShadowSlots: 2,
	shadowBudget: 1,
	shadowRate: 10
});
engine.addSystem(lights);

// ---------------------------------------------------------------- emissive
const emissive = new TF.EmissiveManager({ scene });
engine.addSystem(emissive);

// ---------------------------------------------------------------- ввод
const input = new TF.InputManager(renderer.domElement);
input.connect();
input.bind('jump', 'Space');
input.bind('sprint', 'ShiftLeft');
input.bindAxis('moveX', 'KeyA', 'KeyD');
input.bindAxis('moveZ', 'KeyW', 'KeyS');

// ---------------------------------------------------------------- игрок
const ctl = new TF.FirstPersonController({
	camera, input, dragToLook: true,
	groundFn: (x, z) => world.groundHeight(x, z),
	speed: 5.2,
	sprintSpeed: 9.0,
	eyeHeight: 1.7,
	jumpSpeed: 4.8
});
ctl.attach(engine);

if (!SHOT) renderer.domElement.addEventListener('click', () => ctl.lock());

// ---------------------------------------------------------------- вьюмодель
const vm = new TF.ViewModel({ camera, visible: false, swayAmp: 0.02, bobAmp: 0.014 });
// Вьюмодель рендерится в собственной сцене: свет основного мира сюда не попадает.
vm.scene.add(new THREE.HemisphereLight(0xd7e5ff, 0x66515a, 2.5));

const fistMat = TF.createStylizedMaterial({ color: 0xffffff, steps: 3, rim: 0.3 });
fistMat.vertexColors = true;
const fist = new THREE.Mesh(TF.createFistGeometry(), fistMat);
fist.scale.setScalar(0.55);

const bladeMat = TF.createStylizedMaterial({ color: 0xffffff, steps: 3, rim: 0.55 });
bladeMat.vertexColors = true;
const sword = new THREE.Mesh(TF.createSwordGeometry({ bladeLength: 0.92 }), bladeMat);
fist.add(sword);

vm.add(fist, {
	offset: { x: 0.3, y: -0.33, z: -0.62 },
	rotation: { x: 0.18, y: -0.42, z: 0.12 }
});
vm.attach(engine); // строго после post.attach(engine)
engine.addSystem({ update: dt => vm.update(dt, ctl) }, 50);

// ---------------------------------------------------------------- звук
const audio = new TF.AudioManager();
audio.setListener(camera);
engine.addSystem(audio, 100);
if (!SHOT) {
	const unlock = () => {
		try { audio.unlock(); } catch (err) { console.warn('[forge-showcase] audio unlock:', err); }
	};
	window.addEventListener('pointerdown', unlock, { once: true });
	window.addEventListener('click', unlock, { once: true });
}

// ---------------------------------------------------------------- HUD
const hud = new TF.Hud({
	title: 'FORGE SHOWCASE',
	hints: ['WASD — идти', 'Shift — бег', 'Space — прыжок', '1 — Hub · 2-7 — зоны', 'Клик — захват мыши · перетаскивание — обзор']
});
if (SHOT) hud.setPrompt('');
else hud.setPrompt('Клик — захват мыши · перетаскивание — обзор');

if (!SHOT) {
	document.addEventListener('pointerlockchange', () => {
		const locked = document.pointerLockElement === renderer.domElement;
		vm.visible = locked;
		hud.setPrompt(locked ? '' : 'Клик — захват мыши · перетаскивание — обзор');
	});
}

// ---------------------------------------------------------------- resize
addEventListener('resize', () => {
	camera.aspect = innerWidth / innerHeight;
	camera.updateProjectionMatrix();
	renderer.setSize(innerWidth, innerHeight);
});

// ---------------------------------------------------------------- UI-каркас
function ensurePanel() {
	let panel = document.getElementById('ui-panel');
	if (panel !== null) return panel;

	panel = document.createElement('div');
	panel.id = 'ui-panel';

	const style = document.createElement('style');
	style.textContent = `
		#ui-panel{position:fixed;top:12px;right:12px;z-index:20;width:min(310px,42vw);
			max-height:calc(100vh - 24px);overflow:auto;padding:10px;border-radius:8px;
			background:rgba(8,11,20,.78);border:1px solid rgba(255,255,255,.16);
			color:#dfe6f7;font:12px/1.45 ui-monospace,Menlo,Consolas,monospace}
		#ui-panel .ui-section{margin:0 0 10px}
		#ui-panel .ui-section:last-child{margin-bottom:0}
		#ui-panel .ui-section-title{margin:0 0 6px;font-size:11px;letter-spacing:.08em;
			text-transform:uppercase;color:#9fb0d8}
		#ui-panel .ui-row{display:flex;gap:6px;flex-wrap:wrap;margin:4px 0}
		#ui-panel .ui-btn-row{display:flex;gap:5px;flex-wrap:wrap;margin:4px 0}
		#ui-panel .ui-btn{cursor:pointer;padding:3px 8px;border-radius:4px;
			border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.06);
			color:#e8edfb;font:inherit}
		#ui-panel .ui-btn:hover{background:rgba(255,255,255,.12)}
		#ui-panel .ui-btn.active{background:#3c5a9a;border-color:#7d9fe6}
		#ui-panel .ui-check{display:flex;align-items:center;gap:6px;cursor:pointer;
			padding:2px 0;flex:1 1 46%}
		#ui-panel .ui-slider{width:100%}
		#ui-panel .ui-slider-label{display:flex;justify-content:space-between;
			align-items:center;gap:8px;color:#9fb0d8}
		#ui-panel .ui-value{min-width:50px;text-align:right;color:#aebcdf;
			font-variant-numeric:tabular-nums}
		#ui-panel .ui-hint{margin:2px 0 6px;font-size:10px;line-height:1.45;color:#6f7a9e}
		#ui-panel .ui-stat{display:flex;justify-content:space-between;gap:8px;
			white-space:nowrap;color:#b9c6e6}
		#ui-panel .ui-stat b{color:#eef3ff;font-weight:600}
		#ui-panel .ui-stat+.ui-stat{margin-top:2px}
	`;
	document.head.appendChild(style);
	document.body.appendChild(panel);
	return panel;
}

const panel = ensurePanel();

function addSection(id, title) {
	const section = document.createElement('section');
	section.className = 'ui-section';
	section.dataset.section = String(id);
	if (title) {
		const h = document.createElement('h3');
		h.className = 'ui-section-title';
		h.textContent = String(title);
		section.appendChild(h);
	}
	const body = document.createElement('div');
	body.className = 'ui-section-body';
	section.appendChild(body);
	panel.appendChild(section);
	return body;
}

function registerButton(el, fn) {
	if (!el) return el;
	el.addEventListener('click', (event) => {
		try { fn(event); } catch (err) { console.warn('[forge-showcase] button:', err); }
	});
	return el;
}

function registerToggle(el, get, set) {
	if (!el) return el;
	const sync = () => {
		try { el.checked = !!get(); } catch (err) { el.checked = false; console.warn('[forge-showcase] toggle get:', err); }
	};
	sync();
	el.addEventListener('change', () => {
		try { set(!!el.checked); } catch (err) { console.warn('[forge-showcase] toggle set:', err); }
	});
	el.__tfGet = get;
	el.__tfSet = set;
	return el;
}

let statsHost = null;
const statRows = [];

function registerStat(get) {
	const el = document.createElement('div');
	el.className = 'ui-stat';
	const label = document.createElement('span');
	const value = document.createElement('b');
	el.appendChild(label);
	el.appendChild(value);
	(statsHost !== null ? statsHost : panel).appendChild(el);
	statRows.push({ label, value, get });
	return el;
}

function teleport(x, z) {
	ctl.teleport(x, world.groundHeight(x, z) + 1, z);
	post.resetHistory();
}

function ground(x, z) {
	return world.groundHeight(x, z);
}

// ---------------------------------------------------------------- реестр зон
function normalizeMeta(meta, path) {
	if (meta === null || typeof meta !== 'object' || typeof meta.id !== 'string' || meta.id.length === 0) {
		console.warn('[forge-showcase] зона без meta.id:', path);
		return null;
	}
	const spawn = Array.isArray(meta.spawn) && meta.spawn.length >= 2 &&
		Number.isFinite(meta.spawn[0]) && Number.isFinite(meta.spawn[1])
		? [meta.spawn[0], meta.spawn[1]] : [0, 0];
	return Object.freeze({
		id: meta.id,
		label: typeof meta.label === 'string' && meta.label.length > 0 ? meta.label : meta.id,
		spawn: Object.freeze(spawn),
		description: typeof meta.description === 'string' ? meta.description : ''
	});
}

async function loadZones() {
	const loaded = await Promise.all(ZONE_MODULES.map(async (path, slot) => {
		try {
			const mod = await import(path);
			if (mod === null || typeof mod !== 'object' || typeof mod.build !== 'function') {
				zoneErrors.push({ zone: path, message: 'Нет build()' });
				console.error('[forge-showcase] зона без build():', path);
				return null;
			}
			const meta = normalizeMeta(mod.meta, path);
			if (meta === null) { zoneErrors.push({ zone: path, message: 'Неверные meta' }); return null; }
			return { meta, build: mod.build, path, slot };
		} catch (err) {
			const reason = err !== null && err !== undefined ? (err.message || err) : err;
			zoneErrors.push({ zone: path, message: String(reason) });
			console.error('[forge-showcase] зона не загружена:', path, reason);
			return null;
		}
	}));
	return loaded.filter(entry => entry !== null);
}

// ---------------------------------------------------------------- ctx для зон
// Правило для зон: движущиеся меши регистрируют себя через
// ctx.post.trackObject(mesh) — иначе TAA мажет их motion vectors.
const ctx = Object.freeze({
	THREE, TF, scene, camera, renderer, engine, rig, fog, post, world, sky,
	physics, particles, weather, lights, emissive, input, audio, ctl, vm, hud,
	addSection,
	registerToggle,
	registerButton,
	registerStat,
	teleport,
	ground
});

// ---------------------------------------------------------------- навигация
const navBody = addSection('navigation', 'Навигация');
const navRow = document.createElement('div');
navRow.className = 'ui-btn-row';
navBody.appendChild(navRow);
const navButtons = new Map();

function makeButton(text, cls) {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'ui-btn' + (cls ? ' ' + cls : '');
	button.textContent = String(text);
	return button;
}

function addNavButton(key, label, fn, title) {
	const button = makeButton(label);
	if (title) button.title = title;
	registerButton(button, fn);
	navRow.appendChild(button);
	navButtons.set(key, button);
	return button;
}

function setNavActive(key) {
	for (const [id, button] of navButtons) {
		const on = id === key;
		button.classList.toggle('active', on);
		button.setAttribute('aria-pressed', on ? 'true' : 'false');
	}
}

function findViewpoint(radii) {
	let best = null;
	for (let i = 0; i < 72; i++) {
		const angle = (i / 72) * Math.PI * 2;
		for (const radius of radii) {
			const x = Math.cos(angle) * radius;
			const z = Math.sin(angle) * radius;
			const h = world.groundHeight(x, z);
			if (h < world.waterLevel + 2.5) continue;
			if (best === null || h > best.h) best = { x, z, h };
		}
	}
	return best !== null ? best : { x: 0, z: 0, h: world.groundHeight(0, 0) };
}

function applySpawn(x, z) {
	ctl.gravity = 14;
	teleport(x, z);
	ctl.yaw = Math.atan2(x, z);
	ctl.pitch = -0.05;
}

function goHub() {
	applySpawn(0, 0);
	window.__currentZone = null;
	setNavActive('hub');
}

function goPanorama() {
	const spot = findViewpoint([36, 52, 68, 84]);
	applySpawn(spot.x, spot.z);
	window.__currentZone = null;
	setNavActive('panorama');
}

function goZone(entry) {
	if (!entry) return;
	applySpawn(entry.meta.spawn[0], entry.meta.spawn[1]);
	window.__currentZone = entry.meta.id;
	setNavActive(entry.meta.id);
}

// Кинематографическая точка для shot-режима. Контент зон строится вокруг
// meta.spawn, а focal-ось направлена к origin (как в applySpawn), поэтому
// ставим камеру снаружи зоны — по радиусу спавна дальше от origin — и смотрим
// обратно на спавн. ctl.update() каждый кадр перезаписывает camera.position из
// feet, поэтому телепортируем feet на высоту кадра минус eyeHeight и гасим
// гравитацию: иначе до снимка камера успеет упасть на уровень глаз.
function applyShotZone(entry) {
	const [sx, sz] = entry.meta.spawn;
	const spawnGround = ground(sx, sz);
	const focalY = spawnGround + 2.5;
	const wide = CAM_MODE !== 'close';
	const radius = wide ? 28 : 8;
	const height = wide ? 15 : 4.5;

	// Единичное направление от origin к спавну — «наружу» от центра сцены.
	let ax = sx;
	let az = sz;
	const len = Math.hypot(ax, az);
	if (len > 1e-4) {
		ax /= len;
		az /= len;
	} else {
		ax = 0;
		az = 1;
	}

	const camX = sx + ax * radius;
	const camZ = sz + az * radius;
	const camY = Math.max(spawnGround + height, ground(camX, camZ) + 3);
	const dx = sx - camX;
	const dy = focalY - camY;
	const dz = sz - camZ;
	const horiz = Math.hypot(dx, dz);

	ctl.gravity = 0;
	ctl.teleport(camX, camY - ctl.eyeHeight, camZ);
	ctl.yaw = Math.atan2(-dx, -dz);
	ctl.pitch = Math.atan2(dy, horiz);
	window.__currentZone = entry.meta.id;
	setNavActive(entry.meta.id);
}

addNavButton('hub', 'Hub', goHub, 'Стартовая точка (0, 0)');
addNavButton('panorama', 'Панорама', goPanorama, 'Обзорная точка на рельефе');

// ---------------------------------------------------------------- время суток
const timeBody = addSection('time', 'Время суток');
const timeSlider = document.createElement('input');
timeSlider.type = 'range';
timeSlider.className = 'ui-slider';
timeSlider.min = '0';
timeSlider.max = '24';
timeSlider.step = '0.1';
timeSlider.value = '10';
timeSlider.setAttribute('aria-label', 'Время суток');
const timeValue = document.createElement('span');
timeValue.textContent = '10.0 ч';
const timeCaption = document.createElement('div');
timeCaption.className = 'ui-slider-label';
const timeCaptionText = document.createElement('span');
timeCaptionText.textContent = '0-24 ч';
timeCaption.appendChild(timeCaptionText);
timeCaption.appendChild(timeValue);
timeBody.appendChild(timeCaption);
timeBody.appendChild(timeSlider);

function applyTime(hours) {
	const h = Math.max(0, Math.min(24, Number(hours) || 0));
	rig.setTime(h);
	sky.setTime(h);
	timeSlider.value = String(h);
	timeValue.textContent = h.toFixed(1) + ' ч';
}

timeSlider.addEventListener('input', () => applyTime(timeSlider.value));

const timePresets = document.createElement('div');
timePresets.className = 'ui-btn-row';
for (const [label, hours] of [['Рассвет', 6.5], ['День', 12], ['Закат', 18.5], ['Ночь', 23]]) {
	const button = makeButton(label);
	registerButton(button, () => applyTime(hours));
	timePresets.appendChild(button);
}
timeBody.appendChild(timePresets);
applyTime(10);

// ---------------------------------------------------------------- погода
const weatherBody = addSection('weather', 'Погода');
const weatherRow = document.createElement('div');
weatherRow.className = 'ui-btn-row';
weatherBody.appendChild(weatherRow);
const weatherButtons = new Map();

function setWeatherActive(mode) {
	for (const [id, button] of weatherButtons) {
		const on = id === mode;
		button.classList.toggle('active', on);
		button.setAttribute('aria-pressed', on ? 'true' : 'false');
	}
}

for (const [mode, label] of [['clear', 'Ясно'], ['rain', 'Дождь'], ['snow', 'Снег'], ['storm', 'Гроза']]) {
	const button = makeButton(label);
	registerButton(button, () => {
		weather.setMode(mode);
		setWeatherActive(mode);
	});
	weatherButtons.set(mode, button);
	weatherRow.appendChild(button);
}
setWeatherActive(weather.mode);

if (typeof weather.addEventListener === 'function') {
	weather.addEventListener('mode', (event) => {
		if (event !== null && event !== undefined && typeof event.mode === 'string') setWeatherActive(event.mode);
	});
}

// ---------------------------------------------------------------- эффекты
const effectsBody = addSection('effects', 'Эффекты');
const effectsGrid = document.createElement('div');
effectsGrid.className = 'ui-row';
effectsBody.appendChild(effectsGrid);

const effectDefs = [
	{
		label: 'SSAO',
		get: () => post.aoOptions.enabled === true,
		set: on => post.setAO({ enabled: on })
	},
	{
		label: 'TAA',
		get: () => post.taaOptions.enabled === true,
		set: on => post.setTAA({ enabled: on })
	},
	{
		label: 'Bloom',
		get: () => post.bloomOptions.enabled === true,
		set: on => post.setBloomEnabled(on)
	},
	{
		label: 'God rays',
		get: () => post.raysOptions.enabled === true,
		set: on => post.setGodRays(on)
	},
	{
		label: 'FXAA',
		get: () => post.fxaa !== false,
		set: on => { post.fxaa = on; }
	},
	{
		label: 'Grade',
		get: () => post.gradeOptions.vignette > 0.001 || Math.abs(post.gradeOptions.saturation - 1) > 0.001,
		set: on => post.setGrade({
			vignette: on ? 0.34 : 0,
			saturation: on ? 1.1 : 1,
			tint: on ? 0xc9d2ff : 0xffffff
		})
	}
];

for (const def of effectDefs) {
	const label = document.createElement('label');
	label.className = 'ui-check';
	const checkbox = document.createElement('input');
	checkbox.type = 'checkbox';
	const text = document.createElement('span');
	text.textContent = def.label;
	label.appendChild(checkbox);
	label.appendChild(text);
	effectsGrid.appendChild(label);
	registerToggle(checkbox, def.get, def.set);
}

// ---------------------------------------------------------------- тени
const shadowsBody = addSection('shadows', 'Тени');
const shadowRow = document.createElement('div');
shadowRow.className = 'ui-btn-row';
shadowsBody.appendChild(shadowRow);
const shadowButtons = new Map();

const shadowHelper = new TF.SunShadowHelper(rig.sun);
shadowHelper.visible = false;
scene.add(shadowHelper);
engine.addSystem({
	update: () => {
		if (shadowHelper.visible === true) shadowHelper.update(camera);
	}
}, 90);

function setShadowPresetActive(preset) {
	for (const [id, button] of shadowButtons) {
		const on = id === preset;
		button.classList.toggle('active', on);
		button.setAttribute('aria-pressed', on ? 'true' : 'false');
	}
}

for (const [preset, label] of [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']]) {
	const button = makeButton(label);
	registerButton(button, () => {
		TF.applyShadowQuality(preset, { rig, lights });
		setShadowPresetActive(preset);
	});
	shadowButtons.set(preset, button);
	shadowRow.appendChild(button);
}
setShadowPresetActive('high');

const helperLabel = document.createElement('label');
helperLabel.className = 'ui-check';
const helperCheckbox = document.createElement('input');
helperCheckbox.type = 'checkbox';
const helperText = document.createElement('span');
helperText.textContent = 'SunShadowHelper';
helperLabel.appendChild(helperCheckbox);
helperLabel.appendChild(helperText);
shadowsBody.appendChild(helperLabel);
registerToggle(helperCheckbox, () => shadowHelper.visible === true, on => { shadowHelper.visible = on; });

// ---------------------------------------------------------------- статистика
const statsBody = addSection('stats', 'Статистика');
statsHost = statsBody;

function detailInstanceCount() {
	const stats = world.details !== null && world.details !== undefined ? world.details.stats : null;
	if (stats === null || stats === undefined) return 0;
	let total = 0;
	for (const type of ['tree', 'rock', 'bush', 'grass', 'flower']) {
		total += Number(stats[type]) || 0;
	}
	return total;
}

registerStat(() => {
	const fps = engine.stats !== null && engine.stats !== undefined && Number.isFinite(engine.stats.fps)
		? engine.stats.fps : 0;
	return 'FPS: ' + fps.toFixed(0);
});
registerStat(() => 'Draw calls: ' + renderer.info.render.calls);
registerStat(() => 'Triangles: ' + renderer.info.render.triangles);
registerStat(() => 'Instances: ' + detailInstanceCount());

engine.addSystem({
	update: () => {
		for (let i = 0; i < statRows.length; i++) {
			const row = statRows[i];
			let text = '—';
			try { text = String(row.get()); } catch { text = '—'; }
			const sep = text.indexOf(': ');
			if (sep === -1) {
				row.label.textContent = text;
				row.value.textContent = '';
			} else {
				row.label.textContent = text.slice(0, sep);
				row.value.textContent = text.slice(sep + 2);
			}
		}
	}
}, 180);

// input.endFrame() — строго в конце кадра, после контроллера и вьюмодели.
engine.addSystem({ update: () => input.endFrame() }, 200);

// ---------------------------------------------------------------- загрузка зон
window.__currentZone = null;
const zoneEntries = await loadZones();

for (const entry of zoneEntries) {
	addNavButton(
		entry.meta.id,
		entry.meta.label,
		() => goZone(entry),
		entry.meta.description
	);
}

// Зоны строятся после всех базовых секций: их addSection-ы идут следом.
const zoneDisposers = [];
const zoneApis = new Map();
for (const entry of zoneEntries) {
	try {
		const api = await entry.build(ctx);
		zoneApis.set(entry.meta.id, api);
		if (api !== null && api !== undefined && typeof api.dispose === 'function') {
			zoneDisposers.push(api.dispose.bind(api));
		}
	} catch (err) {
		zoneErrors.push({ zone: entry.meta.id, message: String(err.message || err) });
		console.error('[forge-showcase] build зоны «' + entry.meta.id + '»:', err);
	}
}

const explorer = await createApiExplorer({
	goToZone(id) {
		if (id === 'hub') goPanorama();
		else {
			const entry = zoneEntries.find(zone => zone.meta.id === id);
			if (entry) applyShotZone(entry);
		}
		post.resetHistory();
	},
	zoneErrors
});

// ---------------------------------------------------------------- стартовая точка
const initialZone = ZONE_PARAM !== null
	? zoneEntries.find(entry => entry.meta.id === ZONE_PARAM) || null
	: null;

if (ZONE_PARAM !== null && initialZone === null) {
	console.warn('[forge-showcase] зона не найдена:', ZONE_PARAM);
}

if (initialZone !== null) {
	// В shot-режиме не используем eye-level спавн: cam=wide|close должны давать
	// разные кинематографические кадры, а не одинаковый вид «с уровня глаз».
	if (SHOT) applyShotZone(initialZone);
	else goZone(initialZone);
} else if (CAM_MODE === 'wide') {
	goPanorama();
} else if (CAM_MODE === 'close') {
	const spot = findViewpoint([10, 14, 18, 22]);
	applySpawn(spot.x, spot.z);
	window.__currentZone = null;
	setNavActive(null);
} else {
	goHub();
}

if (params.get('api')) explorer.show(params.get('api'), true);

// ---------------------------------------------------------------- клавиши 1..7
window.addEventListener('keydown', (event) => {
	if (event.ctrlKey || event.metaKey || event.altKey) return;
	const target = event.target;
	if (target !== null && target !== undefined) {
		const tag = target.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true) return;
	}
	const match = /^(?:Digit|Numpad)([1-7])$/.exec(event.code);
	if (match === null) return;
	event.preventDefault();
	const index = Number(match[1]);
	if (index === 1) {
		goHub();
		return;
	}
	const entry = zoneEntries.find(item => item.slot === index - 2);
	if (entry !== undefined) goZone(entry);
	else console.warn('[forge-showcase] зона для клавиши ' + index + ' не загружена');
});

// ---------------------------------------------------------------- dispose
let disposed = false;

function disposeAll() {
	if (disposed === true) return;
	disposed = true;
	try { engine.stop(); } catch { /* уже остановлен */ }
	explorer.dispose();

	// Зоны строились по порядку реестра — снимаем их в обратном порядке,
	// чтобы зависимые от общих менеджеров объекты ушли первыми.
	for (let i = zoneDisposers.length - 1; i >= 0; i--) {
		try { zoneDisposers[i](); } catch (err) { console.warn('[forge-showcase] dispose зоны:', err); }
	}
	// shadowHelper и hud создаются после зон/агентов — снимаем UI первым.
	try { shadowHelper.dispose(); } catch { /* no-op */ }
	try { hud.dispose(); } catch { /* no-op */ }

	// Порядок — обратный bootstrap: audio → vm → ctl → input → emissive →
	// lights → sky → world → weather → particles → post → engine → rig →
	// renderer (у physics/fog собственного dispose нет).
	const teardown = [
		() => audio.dispose(),
		() => vm.detach(),
		() => ctl.detach(),
		() => input.dispose(),
		() => emissive.dispose(),
		() => lights.dispose(),
		() => sky.dispose(),
		() => world.dispose(),
		() => weather.dispose(),
		() => particles.dispose(),
		() => post.dispose(),
		() => engine.dispose(),
		() => rig.dispose(),
		() => renderer.dispose()
	];
	for (const step of teardown) {
		try { step(); } catch (err) { console.warn('[forge-showcase] dispose:', err); }
	}
}

window.__dispose = disposeAll;
window.addEventListener('pagehide', disposeAll, { once: true });

// ---------------------------------------------------------------- старт
engine.start();

window.__dbg = { world, engine, ctl, zone: () => window.__currentZone };
window.__showcase = {
	catalog: explorer.catalog,
	find: explorer.find,
	show: explorer.show,
	zones: zoneEntries.map(entry => entry.meta),
	errors: zoneErrors,
	context: ctx,
	lab: zoneApis.get('lab')
};
window.__ready = zoneErrors.length === 0;
