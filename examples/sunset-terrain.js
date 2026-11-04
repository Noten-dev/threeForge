import * as THREE from 'three';
import { Terrain, createTerrainMaterial, createLightRig, FogManager, createSkySystem,
	PostPipeline, Engine } from '../src/threeforge-v2_6_0.js';

// Только существующие API движка: фотография не используется как фон/текстура.
const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(720, 960);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
document.body.append(renderer.domElement);
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x202039, 60, 448);
const camera = new THREE.PerspectiveCamera(58, 720 / 960, 0.5, 6500);
const rig = createLightRig({ scene, camera, autoAdvance: false, time: 18.05, shadowFar: 500 });
const defaultPalette = Object.fromEntries(Object.entries(rig.cycle.palette).map(([key, value]) => [key, value.clone()]));
const fog = new FogManager({ scene, camera, sunCycle: rig.cycle, baseColor: rig.cycle.horizonColor,
	baseFar: 6500, adaptiveFar: false, waterLevel: -1000, distanceScale: 12 });
const terrain = new Terrain({ seed: 7, amplitude: 85, scale: 0.0018, octaves: 5, ridgeMix: 0.25, waterLevel: -1000 });
const material = createTerrainMaterial({ textures: false, color: 0x888888, roughness: 1, fog });
const terrainGroup = new THREE.Group();
for (let z = -1; z <= 0; z++) for (let x = -1; x <= 0; x++) {
	const mesh = new THREE.Mesh(terrain.buildChunkGeometry(x, z, 2400, 160), material);
	mesh.position.set(x * 2400, 0, z * 2400);
	mesh.castShadow = true;
	mesh.receiveShadow = true;
	terrainGroup.add(mesh);
}
scene.add(terrainGroup);
camera.position.set(0, terrain.height(0, 0) + 18, 0);
camera.lookAt(0, camera.position.y + 690, 1500);
const engine = new Engine({ renderer, scene, camera });
const post = new PostPipeline({ renderer, scene, camera, fog, fxaa: true, ao: { enabled: false },
	bloom: { enabled: false } });
post.attach(engine);
let sky = null;
let currentLook = '';
function setLook(look) {
	if (sky) sky.dispose();
	for (const [key, value] of Object.entries(defaultPalette)) rig.cycle.palette[key].copy(value);
	const photo = look === 'photo';
	if (photo) {
		const palette = { zenithDay: 0x474b73, zenithNight: 0x343b5b,
			horizonDay: 0xa32a36, horizonNight: 0x151628, sunset: 0xff0802,
			sunDeep: 0xffd520, sunWarm: 0xffbd42,
			hemiSkyDay: 0x55536f, hemiSkyNight: 0x28243b,
			groundDay: 0x25222a, groundNight: 0x090811 };
		for (const [key, value] of Object.entries(palette)) rig.cycle.palette[key].set(value);
		rig.cycle.palette.sunset.multiplyScalar(2.5);
	}
	sky = createSkySystem({ scene, camera, lights: rig, fog, post,
		sky: photo ? { gradientStart: -0.02, gradientEnd: 0.55,
			sunHalo: 0, sunHDR: 0, starBrightness: 0, horizonVeil: 0.2, veilHeight: 0.035,
			sunset: { enabled: true, width: 0.018, bandHeight: 0.25, azimuthPower: 0.25,
				horizonColor: 0xffdf24, horizonIntensity: 3, bandColor: 0xff100b, bandIntensity: 0.9,
				zenithColor: 0x343b5b } } : {},
		clouds: photo ? { coverage: 0.55, softness: 0.22, opacity: 0.88,
			scale: 3.5, warp: 1.1, horizonSoft: 0.012, fadeStart: 40, fadeEnd: 120,
			streaks: { enabled: true, stretch: 5, detail: 1.8, angle: 0.12 },
			colorBright: 0xffa3a6, colorDark: 0x493451, brightness: 1.2, windSpeed: 0 } : { windSpeed: 0 }
	});
	post.setGrade({ saturation: photo ? 1.08 : 1 });
	currentLook = look;
}
function render({ look = currentLook || 'photo', time = 18.05, fogOn = true, fogPreset = 'auto', distanceScale = 12,
	postEnabled = true } = {}) {
	if (look !== currentLook) setLook(look);
	rig.setTime(time);
	rig.update(0);
	post.enabled = postEnabled;
	fog.setShaderColorSpace(postEnabled ? 'linear' : 'srgb');
	fog.setDistanceScale(distanceScale).setEnabled(fogOn).setPreset(fogPreset, true);
	sky.update(0);
	post.resetHistory();
	post.render();
	document.querySelector('#look').value = look;
	document.querySelector('#time').value = time;
	document.querySelector('#fog').checked = fogOn;
	document.querySelector('#fog-preset').value = fogPreset;
	document.querySelector('#fog-scale').value = distanceScale;
	document.querySelector('#status').textContent = `${rig.cycle.timeString} · высота солнца ${(rig.cycle.elevation * 180 / Math.PI).toFixed(2)}°`;
	return { look, time, fogOn, fogPreset, distanceScale, postEnabled, elevation: rig.cycle.elevation * 180 / Math.PI,
		sunIntensity: rig.sun.intensity, hemiIntensity: rig.hemi.intensity,
		shadowIntensity: rig.sun.shadow.intensity, hdr: post.hdr,
		glError: renderer.getContext().getError() };
}
function fromUI() {
	render({ look: document.querySelector('#look').value,
		time: Number(document.querySelector('#time').value), fogOn: document.querySelector('#fog').checked,
		fogPreset: document.querySelector('#fog-preset').value, distanceScale: Number(document.querySelector('#fog-scale').value) });
}
for (const selector of ['#look', '#time', '#fog', '#fog-preset', '#fog-scale']) document.querySelector(selector).oninput = fromUI;
render();
window.__sunset = { render, renderer, scene, camera, rig, fog, sky: () => sky, terrain, post };
window.__ready = true;
