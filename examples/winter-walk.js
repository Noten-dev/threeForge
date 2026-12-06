import * as THREE from 'three';
import { createWinterScene, ground, length, pathX } from './winter-walk-scene.js';

const viewport = document.querySelector('#scene');
const status = document.querySelector('#status');
const deck = document.querySelector('.deck');
const play = document.querySelector('#play');
const reset = document.querySelector('#reset');
const trail = document.querySelector('#trail');
const distanceLabel = document.querySelector('#distance');
const sectionLabel = document.querySelector('#section');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const still = new URLSearchParams(location.search).get('shot') === '1';
const { clamp, lerp } = THREE.MathUtils;

function start() {
	const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
	renderer.outputColorSpace = THREE.SRGBColorSpace;
	renderer.toneMapping = THREE.ACESFilmicToneMapping;
	renderer.toneMappingExposure = 1.02;
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.type = THREE.PCFShadowMap;
	renderer.shadowMap.autoUpdate = false;
	renderer.shadowMap.needsUpdate = true;
	const canvas = renderer.domElement;
	viewport.append(canvas);
	const { scene, update } = createWinterScene();
	// The forest is fully veiled by fog before the far plane.
	const camera = new THREE.PerspectiveCamera(54, 1, .075, 92);
	const keys = new Set();
	const walkKeys = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space']);
	let distance = 0, speed = 0, time = 0, yaw = 0, pitch = 0, lookYaw = 0, lookPitch = 0;
	let walking = false, pointer = null, lastX, lastY, previous = 0, frame = 0, lost = false;
	let lastMeter = -1;

	trail.max = length;
	if (matchMedia('(pointer: coarse)').matches) document.querySelector('#hint').textContent = 'Потяните сцену для обзора';

	function requestFrame() {
		if (!frame && !lost && !document.hidden) frame = requestAnimationFrame(render);
	}

	function setWalking(value) {
		walking = value;
		play.textContent = value ? 'Пауза' : distance >= length ? 'Сначала' : 'Старт';
		play.setAttribute('aria-label', value ? 'Приостановить прогулку' : distance >= length ? 'Пройти снова' : 'Начать прогулку');
		requestFrame();
	}

	function syncProgress() {
		trail.value = distance;
		const meter = Math.floor(distance);
		if (meter === lastMeter) return;
		lastMeter = meter;
		distanceLabel.textContent = `${meter} / ${length} м`;
		sectionLabel.textContent = meter >= length ? 'Финиш' : meter >= 74 ? 'Опушка' : meter >= 34 ? 'Лощина' : 'Тропа';
		trail.setAttribute('aria-valuetext', `${meter} из ${length} метров`);
	}

	function seek(value) {
		distance = clamp(value, 0, length);
		speed = 0;
		setWalking(false);
		syncProgress();
	}

	function toggleWalk() {
		if (distance >= length) seek(0);
		setWalking(!walking);
	}

	function render(now) {
		frame = 0;
		const dt = previous ? Math.min((now - previous) / 1000, .12) : 0;
		previous = now;
		const backward = keys.has('ArrowDown') || keys.has('KeyS');
		const forward = keys.has('ArrowUp') || keys.has('KeyW');
		const inputSpeed = backward ? -1.65 : forward || walking ? 1.65 : 0;
		const turn = Number(keys.has('ArrowLeft') || keys.has('KeyA')) - Number(keys.has('ArrowRight') || keys.has('KeyD'));
		if (turn) yaw = clamp(yaw + turn * dt * 1.1, -1.45, 1.45);
		const reduced = motion.matches || still;
		const ease = reduced ? 1 : 1 - Math.exp(-dt * 13);
		lookYaw = lerp(lookYaw, yaw, ease);
		lookPitch = lerp(lookPitch, pitch, ease);
		speed = inputSpeed ? lerp(speed, inputSpeed, ease) : 0;
		const atFinish = distance === length;
		distance = clamp(distance + speed * dt, 0, length);
		if ((distance === length && walking) || (atFinish && distance < length)) setWalking(false);
		if (!reduced) time += dt;

		const x = pathX(distance), s = distance;
		const sway = !reduced && inputSpeed ? Math.sin(distance * 5.2) : 0;
		const eye = ground(x, s) + 1.66 + sway * .025;
		const ahead = 5.2;
		const targetX = pathX(s + ahead);
		const heading = Math.atan2(targetX - x, ahead);
		const tilt = Math.atan2(ground(targetX, s + ahead) + (camera.aspect < 1 ? .9 : 1.16) - eye, ahead);
		camera.position.set(x + sway * .032, eye, -s);
		camera.rotation.set(tilt + lookPitch, -heading + lookYaw, 0, 'YXZ');
		update(camera, time);
		renderer.render(scene, camera);

		syncProgress();
		if (!reduced || walking || keys.size || Math.abs(lookYaw - yaw) + Math.abs(lookPitch - pitch) > .001) requestFrame();
		if (!frame) previous = 0;
	}

	function resize() {
		const { clientWidth: width, clientHeight: height } = viewport;
		if (!width || !height) return;
		camera.aspect = width / height;
		camera.fov = camera.aspect < 1 ? 66 : 51;
		camera.updateProjectionMatrix();
		renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6, Math.sqrt(2700000 / (width * height))));
		renderer.setSize(width, height, false);
		requestFrame();
	}

	canvas.addEventListener('webglcontextlost', event => {
		event.preventDefault();
		lost = true;
		if (frame) cancelAnimationFrame(frame);
		frame = previous = 0;
		setWalking(false);
		keys.clear();
		deck.inert = true;
		status.textContent = 'Графический контекст потерян. Ожидается восстановление…';
		status.hidden = false;
	});
	canvas.addEventListener('webglcontextrestored', () => {
		lost = false;
		renderer.shadowMap.needsUpdate = true;
		deck.inert = false;
		status.hidden = true;
		requestFrame();
	});
	canvas.addEventListener('pointerdown', event => {
		if (pointer !== null || event.button !== 0) return;
		pointer = event.pointerId;
		lastX = event.clientX;
		lastY = event.clientY;
		canvas.setPointerCapture(pointer);
	});
	canvas.addEventListener('pointermove', event => {
		if (pointer !== event.pointerId) return;
		yaw = clamp(yaw + (event.clientX - lastX) * .004, -1.45, 1.45);
		pitch = clamp(pitch + (event.clientY - lastY) * .004, -.57, .63);
		lastX = event.clientX;
		lastY = event.clientY;
		requestFrame();
	});
	canvas.addEventListener('lostpointercapture', () => { pointer = null; });
	window.addEventListener('keydown', event => {
		if (!walkKeys.has(event.code) || event.altKey || event.ctrlKey || event.metaKey ||
			event.target instanceof HTMLInputElement ||
			(event.code === 'Space' && event.target instanceof HTMLButtonElement)) return;
		event.preventDefault();
		if (event.code === 'Space') {
			if (!event.repeat) toggleWalk();
			return;
		}
		if (event.code === 'ArrowDown' || event.code === 'KeyS' || event.code === 'ArrowUp' || event.code === 'KeyW') setWalking(false);
		keys.add(event.code);
		requestFrame();
	});
	window.addEventListener('keyup', event => { keys.delete(event.code); });
	window.addEventListener('blur', () => keys.clear());
	document.addEventListener('visibilitychange', () => {
		keys.clear();
		previous = 0;
		if (document.hidden && frame) { cancelAnimationFrame(frame); frame = 0; }
		requestFrame();
	});
	window.addEventListener('resize', resize);
	motion.addEventListener('change', requestFrame);
	play.addEventListener('click', toggleWalk);
	reset.addEventListener('click', () => { yaw = pitch = lookYaw = lookPitch = 0; seek(0); });
	trail.addEventListener('input', () => seek(trail.valueAsNumber));
	setWalking(false);
	resize();
	status.hidden = true;
	deck.hidden = false;
}

try {
	start();
} catch (error) {
	status.textContent = 'Не удалось открыть зимний лес. Проверьте, что браузер поддерживает WebGL 2.';
	console.error(error);
}
