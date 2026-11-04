/**
 * Визуальная витрина системы моделей (createModel v2): пресеты и новые
 * примитивы в одном кадре, без террейна — быстрая детерминированная проверка
 * качества рецептов. ?shot=1 — статичный кадр для headless-скриншотов.
 */
import * as THREE from 'three';
import * as TF from 'threeforge';

const params = new URLSearchParams(location.search);
const SHOT = params.get('shot') === '1';

// ---------------------------------------------------------------- renderer
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9db8d8);
scene.fog = new THREE.Fog(0x9db8d8, 70, 150);

const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 400);

// ---------------------------------------------------------------- свет/земля
const hemi = new THREE.HemisphereLight(0xcfdcff, 0x44503e, 1.0);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff1d6, 2.4);
sun.position.set(18, 26, 12);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -40;
sun.shadow.camera.right = 40;
sun.shadow.camera.top = 40;
sun.shadow.camera.bottom = -40;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 90;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.02;
scene.add(sun);
scene.add(sun.target);

const ground = new THREE.Mesh(
	new THREE.CircleGeometry(80, 48),
	new THREE.MeshStandardMaterial({ color: 0x6d7f62, roughness: 1 })
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

// ---------------------------------------------------------------- модели
// Задний ряд — пресеты; передний — примитивы и кастомный рецепт.
const placements = [
	{ preset: 'rover', position: [16, 0], rotY: -0.4 },
	{ preset: 'house', position: [-18, 0], rotY: 0.35 },
	{ preset: 'windmill', position: [-11, 0], rotY: -0.3 },
	{ preset: 'tower', position: [-4.5, 0] },
	{ preset: 'well', position: [0.5, 0], rotY: 0.5 },
	{ preset: 'cart', position: [4.5, 0.02], rotY: 0.7 },
	{ preset: 'campfire', position: [8.5, 0] },
	{ preset: 'character', position: [11, 0], rotY: -0.5 },
	{ preset: 'torch', position: [13, 0], scale: 1.7 },
	{ type: 'torus', geometry: { radius: 0.6, tube: 0.22, radialSegments: 12 }, position: [-7, 7], material: { color: 0xc2643c, roughness: 0.5 }, anchor: 'base' },
	{ type: 'capsule', geometry: { radius: 0.32, length: 0.7 }, position: [-4.6, 7], material: { color: 0x4d7ea8, roughness: 0.4 }, anchor: 'base' },
	{
		type: 'lathe', anchor: 'base', position: [-2.2, 7], material: { color: 0x7a4a8a, roughness: 0.35, metalness: 0.15 },
		geometry: { points: [[0.02, 0], [0.34, 0.04], [0.42, 0.34], [0.26, 0.72], [0.3, 0.98], [0.2, 1.06]], segments: 18 }
	},
	{
		type: 'extrude', anchor: 'base', position: [0.4, 7], rotY: 0.6, material: { color: 0xb0a13c, roughness: 0.55 },
		geometry: { points: [[0, 0], [0.9, 0], [0.9, 0.34], [0.34, 0.34], [0.34, 0.9], [0, 0.9]], depth: 0.42, bevel: 0.03 }
	},
	{
		type: 'tube', anchor: 'base', position: [2.8, 7], material: { color: 0x8a8f98, roughness: 0.3, metalness: 0.7 },
		geometry: {
			radius: 0.055, tubularSegments: 96, radialSegments: 8,
			points: Array.from({ length: 26 }, (_, i) => [Math.cos(i * 0.52) * 0.42, 0.1 + i * 0.075, Math.sin(i * 0.52) * 0.42])
		}
	},
		{
			// Кастомный рецепт: ступени repeat'ом, перила mirror'ом, палитра.
			name: 'stairs', anchor: 'base', position: [6.6, 7], rotY: 0.4,
			materials: { stone: { color: 0x9a958c, roughness: 0.9 }, wood: { color: 0x7a5636, roughness: 0.85 } },
			parts: [
				{ name: 'step', type: 'box', geometry: { width: 1.5, height: 0.16, depth: 0.34, bevel: 0.02 }, position: [0, 0.08, 0], repeat: { count: 6, mode: 'line', step: [0, 0.16, 0.3] }, material: 'stone' },
				{ name: 'post', type: 'box', geometry: { width: 0.07, height: 0.7, depth: 0.07 }, position: [0.78, 0.45, 0.1], repeat: { count: 2, mode: 'line', step: [0, 0.8, 1.5] }, mirror: 'x', material: 'wood' },
				{ name: 'rail', type: 'box', geometry: { width: 0.05, height: 0.05, depth: 1.95 }, position: [0.78, 1.17, 0.85], rotation: [-0.49, 0, 0], mirror: 'x', material: 'wood' }
			]
		}
];

const models = [];
const spinners = [];
for (const item of placements) {
	const { position: place, rotY, ...recipe } = item;
	const model = TF.createModel({ ...recipe, anchor: recipe.anchor !== undefined ? recipe.anchor : 'base' });
	model.position.set(place[0], 0, place[1]);
	if (rotY !== undefined) model.rotation.y = rotY;
	scene.add(model);
	models.push(model);
	const blades = model.getObjectByName('blades');
	if (blades !== null && blades !== undefined) spinners.push(blades);
}

// ---------------------------------------------------------------- камера/кадр
function placeCamera(angle) {
	const radius = 23;
	camera.position.set(Math.sin(angle) * radius - 2, 6.2, Math.cos(angle) * radius + 3.5);
	camera.lookAt(-2, 2.2, 3.4);
}
placeCamera(SHOT ? 0.3 : 0);

addEventListener('resize', () => {
	camera.aspect = innerWidth / innerHeight;
	camera.updateProjectionMatrix();
	renderer.setSize(innerWidth, innerHeight);
});

const clock = new THREE.Clock();
let elapsed = 0;

function frame() {
	const dt = Math.min(clock.getDelta(), 0.1);
	elapsed += dt;
	for (const blades of spinners) blades.rotation.z += dt * 0.7;
	if (!SHOT) placeCamera(elapsed * 0.05);
	renderer.render(scene, camera);
}

if (SHOT) {
	// Детерминированный кадр: несколько прогревочных рендеров без анимации.
	for (let i = 0; i < 3; i++) renderer.render(scene, camera);
	window.__ready = true;
} else {
	renderer.setAnimationLoop(() => {
		frame();
		if (window.__ready !== true) window.__ready = true;
	});
}

window.__dbg = { scene, camera, renderer, models };
