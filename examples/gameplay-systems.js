import * as THREE from 'three';
import {
	Engine, InputManager, FirstPersonController, InteractionSystem, TriggerVolume,
	Inventory, ObjectiveManager, TweenManager, CameraShake,
	AudioManager, Hud
} from 'threeforge';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9db6c7);
scene.fog = new THREE.Fog(0x9db6c7, 18, 55);
const camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 0.1, 100);
camera.position.set(0, 1.65, 4);

scene.add(new THREE.HemisphereLight(0xd7ecff, 0x4c5140, 1.1));
const sun = new THREE.DirectionalLight(0xfff0d6, 2.2);
sun.position.set(-6, 12, 7);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.camera.left = -12;
sun.shadow.camera.right = 12;
sun.shadow.camera.top = 12;
sun.shadow.camera.bottom = -12;
scene.add(sun);

const ground = new THREE.Mesh(
	new THREE.PlaneGeometry(40, 40),
	new THREE.MeshStandardMaterial({ color: 0x7f9366, roughness: 1 })
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

function pedestal(x, color) {
	const mesh = new THREE.Mesh(
		new THREE.BoxGeometry(1.1, 1.2, 1.1),
		new THREE.MeshStandardMaterial({ color, roughness: 0.8 })
	);
	mesh.position.set(x, 0.6, -3);
	mesh.castShadow = true;
	mesh.receiveShadow = true;
	scene.add(mesh);
	return mesh;
}

const chest = pedestal(-2.4, 0x8a5a2b);
const lever = pedestal(2.4, 0x6d7680);
const gate = new THREE.Mesh(
	new THREE.BoxGeometry(3.2, 3, 0.35),
	new THREE.MeshStandardMaterial({ color: 0x5e4a35, roughness: 0.9, metalness: 0.05 })
);
gate.position.set(0, 1.5, -6);
gate.castShadow = true;
scene.add(gate);

const engine = new Engine({ renderer, scene, camera });
const input = new InputManager(document.body);
input.bind('interact', 'KeyE');
input.bindAxis('moveX', 'KeyA', 'KeyD');
input.bindAxis('moveZ', 'KeyW', 'KeyS');
input.attach(engine, 1000);

const player = new FirstPersonController({
	camera, input, groundFn: () => 0, eyeHeight: 1.65, dragToLook: true, speed: 3.4, pitch: -0.18
});
player.attach(engine, -10);

const tweens = new TweenManager().attach(engine, 500);
const shake = new CameraShake({ positionAmplitude: 0.08, rotationAmplitude: 0.015 });
engine.addSystem({
	update(dt) {
		shake.update(dt);
		shake.apply(camera);
	}
}, 950);

const audio = new AudioManager({ masterVolume: 0.6 });
audio.setListener(camera);
audio.createBus('sfx', { volume: 0.8 });
engine.addSystem(audio, 100);

const inventory = new Inventory({ capacity: 8 });
const objectives = new ObjectiveManager();
objectives.add('find-key', { title: 'Найти ключ', target: 1 });
objectives.add('open-gate', { title: 'Открыть ворота', target: 1 });
objectives.add('escape', { title: 'Выйти за ворота', target: 1 });

const hud = new Hud({
	title: 'ИГРОВЫЕ СИСТЕМЫ',
	hints: ['E — взаимодействие', 'Цель: найдите ключ и откройте ворота'],
	crosshair: true
});

const interactions = new InteractionSystem({ camera, input, mode: 'raycast', range: 9 });
interactions.add(chest, {
	label: 'Открыть сундук',
	onInteract: () => {
		if (inventory.count('key') > 0) return;
		inventory.add('key', 1);
		objectives.progress('find-key', 1);
		chest.material.color.set(0xc79a55);
		audio.playTone({ freq: 520, freqEnd: 780, duration: 0.18, gain: 0.2, type: 'triangle', bus: 'sfx' });
	}
});
interactions.add(lever, {
	label: 'Потянуть рычаг',
	onInteract: () => {
		if (objectives.isComplete('open-gate')) return;
		objectives.progress('open-gate', 1);
		tweens.add({ object: gate.position, property: 'y', to: 4.2, duration: 0.8, easing: 'outCubic' });
		lever.rotation.z = 0.35;
		shake.addTrauma(0.45);
		audio.playTone({ freq: 180, freqEnd: 90, duration: 0.4, gain: 0.25, type: 'sawtooth', bus: 'sfx' });
	}
});
interactions.attach(engine, 20);

const gateTrigger = new TriggerVolume({
	shape: 'box', position: [0, 1.5, -6], size: [4, 3, 2], targets: [camera]
});
let escaped = false;
gateTrigger.addEventListener('enter', () => {
	if (escaped) return;
	if (!objectives.isComplete('open-gate')) {
		hud.setPrompt('Ворота закрыты — найдите рычаг');
		return;
	}
	escaped = true;
	objectives.progress('escape', 1);
	hud.setPrompt('Побег завершён');
});
gateTrigger.attach(engine, 30);

objectives.addEventListener('allcomplete', () => {
	hud.setPrompt('Все цели выполнены — можно продолжить исследование');
});

input.addEventListener('pointerlockchange', event => {
	hud.setPrompt(event.locked ? '' : 'Клик — захват мыши');
});

function statusLine() {
	const names = objectives.list().map(goal => `${goal.title}${goal.completed ? ' ✓' : ''}`);
	return `Ключ: ${inventory.count('key')} · Цели: ${names.join(' · ')}`;
}

engine.addSystem({
	update() {
		const prompt = interactions.getPrompt();
		hud.setHints([prompt ? `E — ${prompt}` : statusLine(), 'Цель: ключ → рычаг → ворота'], 'ИГРОВЫЕ СИСТЕМЫ');
	}
}, 900);

addEventListener('resize', () => {
	camera.aspect = innerWidth / innerHeight;
	camera.updateProjectionMatrix();
	renderer.setSize(innerWidth, innerHeight);
});
document.body.addEventListener('click', () => {
	audio.unlock();
	if (!input.pointerLocked) input.lockPointer();
});
hud.setPrompt('Клик — захват мыши');
engine.start();
window.__gameplay = { THREE, engine, scene, camera, input, player, interactions, gateTrigger, inventory, objectives, tweens, shake, audio, hud, chest, lever, gate };
window.__ready = true;
