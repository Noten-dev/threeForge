import * as THREE from 'three';
import * as TF from 'threeforge';

const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
document.body.prepend(renderer.domElement);
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xa6c3d9, 60, 1400);
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.5, 4500);
const rig = TF.createLightRig({ scene, camera, moonShadow: true, autoAdvance: false });
TF.applyShadowQuality('medium', { rig });
const fog = new TF.FogManager({ scene, camera, sunCycle: rig.cycle, waterLevel: -1000, adaptiveFar: false });
const engine = new TF.Engine({ renderer, scene, camera });
const post = new TF.PostPipeline({ renderer, scene, camera, fog, fxaa: true,
	ao: { enabled: true, samples: 8, lights: { hemi: rig.hemi, sun: rig.sun, moon: rig.moon } },
	bloom: { enabled: true, threshold: 1.5, intensity: 0.12 } });
post.attach(engine);
const particles = new TF.ParticleManager({ scene, camera, fog, quality: 'low' });
const lightning = new TF.DirectionalLight(0xcbd9ff, 0);
scene.add(lightning);
const weather = new TF.WeatherManager({ particles, fog, camera, lightning, waterLevel: -1000 });
engine.addSystem(weather, -25);
engine.addSystem(particles, 25);
const sky = TF.createSkySystem({ scene, camera, engine, lights: rig, fog, post, weather, look: 'winter-day', night: { enabled: true },
	sky: { radius: 3000, moonPhase: { enabled: true }, starDensity: 1, starBrightness: 1.2, starRotationSpeed: 0.015, horizonVeil: 0.35, veilHeight: 0.12 },
	clouds: { octaves: 6, fadeStart: 12, fadeEnd: 45, variation: 0.85, massScale: 0.22, detail: 0.6, horizonBlur: 0.9, layers: [
		{ altitude: 550, thickness: 0.85, windMultiplier: 0.75, seed: 31 },
		{ altitude: 1350, thickness: 0.5, coverageMultiplier: 0.72, opacityMultiplier: 0.7, scaleMultiplier: 1.25, windMultiplier: 1.05, windDirectionOffset: 0.25, seed: 73 },
		{ altitude: 2700, thickness: 0.18, coverageMultiplier: 0.45, opacityMultiplier: 0.5, scaleMultiplier: 1.6, windMultiplier: 1.5, windDirectionOffset: -0.35, seed: 109 }
	] } });
engine.addSystem(rig, -30);
engine.addSystem(fog, -20);
const terrain = new TF.Terrain({ seed: 17, amplitude: 38, scale: 0.003, ridgeMix: 0.2, waterLevel: -1000 });
const snow = TF.createTerrainMaterial({ terrain, textures: false, vertexColors: false, color: 0xdce5ec, roughness: 0.96, fog,
	cloudShadows: { enabled: true, cloudLayer: sky.clouds, strength: 0.18 } });
for (let z = -2; z < 2; z++) for (let x = -2; x < 2; x++) {
	const chunk = new THREE.Mesh(terrain.buildChunkGeometry(x, z, 600, 45), snow);
	chunk.position.set(x * 600, 0, z * 600);
	chunk.receiveShadow = true;
	scene.add(chunk);
}
const random = TF.createPRNG(704);
const treeMat = TF.createStylizedMaterial({ color: 0xcddbe4, steps: 4, rim: 0.12 });
TF.installFogPatch(treeMat, fog); TF.installSunShadowPatch(treeMat);
const treeGeo = TF.createTreeGeometry({ trunkColor: 0x344654, leafColor: 0xbacbd7, leafTipColor: 0xe5ecf0 });
treeMat.vertexColors = true;
const trees = TF.scatterProps({ geometry: treeGeo, material: treeMat, count: 620, seed: 54,
	bounds: { minX: -500, maxX: 500, minZ: -850, maxZ: 80 }, scale: [3.5, 8],
	heightFn: (x, z) => terrain.height(x, z), densityFn: (x, z) => Math.abs(x) < 65 && z > -160 ? 0 : 1 });
scene.add(trees.group);
const mountainMat = TF.createStylizedMaterial({ color: 0x8a9eae, steps: 4, flatShading: true, rim: false });
TF.installFogPatch(mountainMat, fog); TF.installSunShadowPatch(mountainMat);
const capMat = new THREE.MeshStandardMaterial({ color: 0xdce5ec, roughness: 1, flatShading: true });
TF.installFogPatch(capMat, fog); TF.installSunShadowPatch(capMat);
for (let i = 0; i < 19; i++) {
	const height = 160 + random() * 270, width = 100 + random() * 110;
	const mountain = new THREE.Mesh(new THREE.ConeGeometry(width, height, 5 + i % 3, 3), mountainMat);
	mountain.position.set((i - 9) * 155, height * 0.5 - 20, -800 - random() * 420);
	mountain.rotation.y = random() * Math.PI;
	scene.add(mountain);
	const cap = new THREE.Mesh(new THREE.ConeGeometry(width * 0.458, height * 0.45, 5 + i % 3, 2), capMat);
	cap.position.copy(mountain.position); cap.position.y += height * 0.275; cap.rotation.copy(mountain.rotation);
	scene.add(cap);
}
const rocks = TF.scatterProps({ geometry: TF.createRockGeometry({ seed: 18, radius: 1, detail: 1 }),
	material: mountainMat, seed: 70, count: 65, radius: 240, scale: [2, 9], heightFn: (x, z) => terrain.height(x, z) });
scene.add(rocks.group);
camera.position.set(0, terrain.height(0, 60) + 10, 60);
let yaw = 0, pitch = 0.12;
function view() { camera.rotation.order = 'YXZ'; camera.rotation.set(pitch, yaw, 0); }
view();
let dragging = false;
renderer.domElement.addEventListener('pointerdown', event => { dragging = true; renderer.domElement.setPointerCapture(event.pointerId); });
renderer.domElement.addEventListener('pointerup', () => { dragging = false; });
renderer.domElement.addEventListener('pointermove', event => {
	if (!dragging) return; yaw -= event.movementX * 0.003; pitch = THREE.MathUtils.clamp(pitch - event.movementY * 0.003, -0.3, 1.1); view(); post.resetHistory();
});
renderer.domElement.addEventListener('wheel', event => { event.preventDefault(); camera.fov = THREE.MathUtils.clamp(camera.fov + event.deltaY * 0.03, 35, 85); camera.updateProjectionMatrix(); post.resetHistory(); }, { passive: false });

const $ = id => document.getElementById(id);
const names = { 'winter-day': 'Холодный день', 'rose-dusk': 'Розовые сумерки', 'coral-sunset': 'Коралловый закат', 'golden-dawn': 'Золотой рассвет', 'clear-noon': 'Ясный полдень', 'blue-hour': 'Синий час', 'starry-night': 'Звёздная ночь' };
for (const id of ['look-from', 'look-to']) for (const [value, label] of Object.entries(names)) {
	const option = document.createElement('option'); option.value = value; option.textContent = label; $(id).append(option);
}
$('look-to').value = 'rose-dusk';
let automatic = false, autoTime = 0, autoIndex = 0, uiTime = 0;
function syncControls() {
	const a = sky.getAtmosphere(), c = a.clouds;
	$('layer-heights').textContent = 'Высоты: ' + sky.cloudLayers.map(layer => Math.round(layer.uniforms.uCloudLayer.value.x)).join(' / ') + ' м';
	$('time').value = a.time; $('clock').textContent = rig.cycle.timeString;
	$('coverage').value = c.coverage; $('cloud-size').value = 5 / c.scale;
	$('variation').value = c.variation; $('mass-size').value = 1.08 - c.massScale;
	$('cloud-altitude').value = c.altitude; $('layer-depth').value = c.layerSpread; $('night-darkness').value = a.night.strength;
	$('detail').value = c.detail; $('horizon-blur').value = c.horizonBlur;
	$('haze').value = a.fog.distanceScale; $('ambient').value = a.hemiIntensityScale;
	const day = rig.cycle.dayFactor > 0.5;
	for (const [id, color] of [['zenith', a.sunset.enabled ? a.sunset.zenithColor : a.palette[day ? 'zenithDay' : 'zenithNight']],
		['horizon', a.sunset.enabled ? a.sunset.horizonColor : a.palette[day ? 'horizonDay' : 'horizonNight']],
		['band', a.sunset.bandColor], ['cloud-bright', c.colorBright], ['cloud-dark', c.colorDark], ['fog-color', a.fog.color]]) $(id).value = '#' + color.getHexString();
}
function stopAuto() { automatic = false; $('auto').setAttribute('aria-pressed', 'false'); }
function selectLook(name, duration = Number($('duration').value)) {
	sky.setLook(name, {}, { duration });
	if (duration === 0) syncControls();
}
function mixLooks() {
	stopAuto();
	const value = Number($('mix').value) / 100;
	$('mix-value').textContent = Math.round(value * 100) + '%';
	sky.blendLooks($('look-from').value, $('look-to').value, value, { duration: 0.35 });
}
$('mix').oninput = mixLooks;
for (const id of ['look-from', 'look-to']) $(id).onchange = mixLooks;
$('duration').oninput = () => { $('duration-value').textContent = $('duration').value; };
$('apply').onclick = () => { stopAuto(); selectLook($('look-to').value); };
$('auto').onclick = () => { automatic = !automatic; autoTime = 0; $('auto').setAttribute('aria-pressed', String(automatic)); };
function edit(settings) { stopAuto(); sky.setAtmosphere(settings, { duration: 0.35 }); }
$('time').oninput = event => edit({ time: Number(event.target.value) });
for (const [id, name, convert] of [['coverage', 'coverage', x => x], ['cloud-size', 'scale', x => 5 / x], ['variation', 'variation', x => x],
	['mass-size', 'massScale', x => 1.08 - x], ['cloud-altitude', 'altitude', x => x], ['layer-depth', 'layerSpread', x => x], ['detail', 'detail', x => x], ['horizon-blur', 'horizonBlur', x => x]]) {
	$(id).oninput = event => edit({ clouds: { [name]: convert(Number(event.target.value)) } });
}
$('night-darkness').oninput = event => edit({ night: { enabled: true, strength: Number(event.target.value) } });
$('ambient').oninput = event => edit({ hemiIntensityScale: Number(event.target.value) });
$('haze').oninput = event => edit({ fog: { distanceScale: Number(event.target.value) } });
$('zenith').oninput = event => edit({ palette: { zenithDay: event.target.value, zenithNight: event.target.value }, sunset: { zenithColor: event.target.value } });
$('horizon').oninput = event => edit({ palette: { horizonDay: event.target.value, horizonNight: event.target.value }, sunset: { horizonColor: event.target.value, horizonIntensity: 1 } });
$('band').oninput = event => edit({ sunset: { enabled: true, strength: 1, bandColor: event.target.value, bandIntensity: 1 } });
for (const [id, name] of [['cloud-bright', 'colorBright'], ['cloud-dark', 'colorDark']]) $(id).oninput = event => edit({ clouds: { [name]: event.target.value } });
$('fog-color').oninput = event => edit({ fog: { color: event.target.value } });
function setWeather(mode) {
	weather.setMode(mode);
	for (const button of document.querySelectorAll('[data-weather]')) button.setAttribute('aria-pressed', String(button.dataset.weather === mode));
}
for (const button of document.querySelectorAll('[data-weather]')) button.onclick = () => setWeather(button.dataset.weather);
engine.addSystem({ update: dt => {
	snow.tfTerrain.setCloudShadow({ dir: rig.cycle.sunDirection });
	if (automatic) {
		autoTime += dt;
		if (autoTime >= Math.max(4, Number($('duration').value) + 3)) {
			autoTime = 0; const keys = Object.keys(names); autoIndex = (autoIndex + 1) % keys.length;
			selectLook(keys[autoIndex]);
		}
	}
	uiTime += dt;
	if (uiTime > 0.15) {
		uiTime = 0; $('clock').textContent = rig.cycle.timeString;
		$('state').textContent = `${sky.look} · ${Math.round(sky.getState().transition * 100)}% · ${weather.modeLabel} · слой ${Math.round(sky.clouds.overcast * 100)}%`;
		// Не передвигаем ползунок под рукой во время редактирования.
		if (sky.getState().transition === 1 && !document.querySelector('input:active')) syncControls();
	}
} }, 20);
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); post.resetHistory(); });
selectLook('winter-day', 0);
engine.start();
window.__atmosphere = { renderer, scene, camera, rig, fog, sky, post, engine, particles, weather, selectLook, setWeather };
window.__ready = true;
