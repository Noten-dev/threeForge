import * as THREE from 'three';
import { PostPipeline, SunLight } from '../src/threeforge-v2_6_0.js';

// Фиксированные параметры: без случайности, анимации и зависимости от DPR.
const presets = {
	day: { sun: 3, hemi: 0.6, local: 0, background: 0x8caac8 },
	night: { sun: 0.04, hemi: 0.08, local: 30, background: 0x080e20 },
	interior: { sun: 0, hemi: 0.12, local: 70, background: 0x151922 }
};
const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(960, 480);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.info.autoReset = false;
document.body.append(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 2, 0.1, 80);
camera.position.set(8, 6, 15);
camera.lookAt(0, 1, 0);
const sun = new SunLight(0xfff0df, 3);
sun.position.set(6, 10, 4);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.camera.far = 35;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
const hemi = new THREE.HemisphereLight(0xc5dcff, 0x655646, 0.6);
const local = new THREE.PointLight(0xffbc78, 0, 15, 2);
local.position.set(0, 4, 2);
scene.add(sun, hemi, local);
const floor = new THREE.Mesh(new THREE.PlaneGeometry(30, 20),
	new THREE.MeshStandardMaterial({ color: 0x888888, roughness: 1 }));
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);
const room = new THREE.Group();
const wallMaterial = new THREE.MeshStandardMaterial({ color: 0x999999, roughness: 1 });
for (const [size, position] of [
	[[18, 7, 0.3], [0, 3.5, -5]],
	[[0.3, 7, 12], [-9, 3.5, 1]],
	[[0.3, 7, 12], [9, 3.5, 1]]
]) {
	const wall = new THREE.Mesh(new THREE.BoxGeometry(...size), wallMaterial);
	wall.position.set(...position);
	wall.receiveShadow = true;
	room.add(wall);
}
scene.add(room);
const gray = new THREE.Color().setRGB(0.18, 0.18, 0.18);
const materials = [
	new THREE.MeshStandardMaterial({ color: gray, roughness: 0.5 }),
	new THREE.MeshStandardMaterial({ color: 0xd8d8d8, metalness: 1, roughness: 0.2 }),
	new THREE.MeshStandardMaterial({ color: 0x9b4e31, roughness: 0.95 }),
	new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xff6622, emissiveIntensity: 2 }),
	new THREE.MeshStandardMaterial({ color: 0x83caff, roughness: 0.15, transparent: true, opacity: 0.5 })
];
const sphere = new THREE.SphereGeometry(0.9, 40, 24);
materials.forEach((material, i) => {
	const mesh = new THREE.Mesh(sphere, material);
	mesh.position.set((i - 2) * 2.5, 1, 0);
	mesh.castShadow = !material.transparent;
	mesh.receiveShadow = true;
	scene.add(mesh);
});
const post = new PostPipeline({ renderer, scene, camera, ao: { enabled: false }, fxaa: true });
let preset = 'day';
function render() { post.render(); }
function selectPreset(name) {
	preset = name;
	const p = presets[name];
	sun.intensity = p.sun;
	hemi.intensity = p.hemi;
	local.intensity = p.local;
	scene.background = new THREE.Color(p.background);
	room.visible = name === 'interior';
	post.resetHistory();
	render();
	document.querySelector('#status').textContent = `${name} · 960×480 · DPR 1 · exposure 1`;
}
document.querySelector('#preset').onchange = e => selectPreset(e.target.value);
document.querySelector('#aa').onchange = e => {
	post.fxaa = e.target.value === 'fxaa';
	post.setTAA({ enabled: e.target.value === 'taa', velocityPass: false });
	render();
};
document.querySelector('#save').onclick = () => {
	const data = { preset, ...presets[preset], width: 960, height: 480, dpr: 1,
		exposure: renderer.toneMappingExposure, toneMapping: renderer.toneMapping,
		outputColorSpace: renderer.outputColorSpace, hdr: post.hdr,
		fxaa: post.fxaa, taa: post.taaOptions.enabled,
		shadow: { mapSize: 1024, bias: -0.0004, normalBias: 0.03, far: 35 } };
	const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
	const link = document.createElement('a');
	link.href = url;
	link.download = `lighting-${preset}.json`;
	link.click();
	URL.revokeObjectURL(url);
};
selectPreset(new URLSearchParams(location.search).get('preset') in presets
	? new URLSearchParams(location.search).get('preset') : 'day');
window.__lighting = { THREE, PostPipeline, renderer, scene, camera, post, selectPreset, render };
window.__ready = true;
