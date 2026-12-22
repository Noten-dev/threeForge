import test from 'node:test';
import assert from 'node:assert/strict';
import { Object3D, PerspectiveCamera } from 'three';
import {
	Engine,
	ObjectPool,
	TweenManager,
	TF_EASING,
	CameraShake,
	WaypointPath,
	NpcController
} from '../../threeForge.js';

test('ObjectPool: prewarm, acquire, release and reuse', () => {
	let nextId = 0;
	const pool = new ObjectPool({
		create: () => ({ id: nextId++, used: false }),
		reset: item => { item.used = true; },
		initialSize: 2,
		maxSize: 2
	});
	assert.deepEqual(pool.stats(), { available: 2, active: 0, created: 2, reused: 0 });

	const first = pool.acquire();
	const second = pool.acquire();
	assert.notEqual(first, second);
	assert.equal(first.used, true, 'reset runs on acquire');
	assert.equal(pool.acquire(), null, 'maxSize is respected');
	assert.deepEqual(pool.stats(), { available: 0, active: 2, created: 2, reused: 2 });

	assert.equal(pool.release(first), true);
	assert.equal(pool.release(first), false, 'double release is rejected');
	assert.deepEqual(pool.stats(), { available: 1, active: 1, created: 2, reused: 2 });

	const reused = pool.acquire();
	assert.equal(reused, first);
	assert.equal(pool.stats().reused, 3);
	pool.releaseAll();
	assert.equal(pool.stats().active, 0);
	assert.equal(pool.stats().available, 2);
});

test('ObjectPool: dispose callback clears active and cached objects', () => {
	let disposed = 0;
	const pool = new ObjectPool({ create: () => ({}), dispose: () => disposed++ });
	const item = pool.acquire();
	pool.release(item);
	pool.clear();
	assert.equal(disposed, 1);
	const item2 = pool.acquire();
	pool.dispose();
	assert.equal(disposed, 2);
	assert.equal(pool.active.size, 0);
	assert.equal(pool.available.length, 0);
});

test('ObjectPool: rejects invalid factories and empty create results', () => {
	assert.throws(() => new ObjectPool({}), /create/);
	assert.throws(() => new ObjectPool({ create: () => null, initialSize: 1 }), /create/);
	assert.throws(() => new ObjectPool({ create: () => undefined, initialSize: 1 }), /create/);
});

test('TweenManager: linear tween, delay and completion', () => {
	const values = [];
	let completed = 0;
	const manager = new TweenManager();
	const tween = manager.add({
		from: 0,
		to: 10,
		duration: 2,
		delay: 1,
		onUpdate: value => values.push(value),
		onComplete: () => completed++
	});
	manager.update(0.5);
	assert.deepEqual(values, [], 'delay delays the first update');
	manager.update(0.5);
	assert.equal(values.length, 1);
	assert.equal(values[0], 0);
	manager.update(1);
	assert.equal(tween.value, 5);
	manager.update(1);
	assert.equal(tween.value, 10);
	assert.equal(completed, 1);
	assert.equal(manager.length, 0);
});

test('TweenManager: easing strings and object properties', () => {
	const values = [];
	const manager = new TweenManager();
	manager.add({
		from: 0,
		to: 8,
		duration: 1,
		easing: 'outQuad',
		onUpdate: value => values.push(value)
	});
	manager.update(0.5);
	assert.equal(values[0], 6, 'outQuad at t=0.5 is 0.75');

	const target = { opacity: 0.2 };
	manager.add({ object: target, property: 'opacity', to: 0.8, duration: 1 });
	manager.update(0.5);
	assert.equal(target.opacity, 0.5);
	manager.update(0.5);
	assert.equal(target.opacity, 0.8);
	assert.equal(TF_EASING.outQuad(0.5), 0.75);
});

test('TweenManager: repeat with yoyo reverses direction', () => {
	const values = [];
	let repeated = 0;
	const manager = new TweenManager();
	const tween = manager.add({
		from: 0,
		to: 1,
		duration: 1,
		repeat: 1,
		yoyo: true,
		onUpdate: value => values.push(value),
		onRepeat: () => repeated++
	});
	manager.update(1);
	manager.update(1);
	assert.equal(repeated, 1);
	assert.equal(tween.finished, true);
	assert.ok(values.includes(1) && values.includes(0), 'both ends are visited');
	assert.equal(manager.length, 0);
});

test('TweenManager: pause, resume and kill', () => {
	const manager = new TweenManager();
	const tween = manager.add({ from: 0, to: 1, duration: 1 });
	manager.update(0.25);
	assert.equal(tween.value, 0.25);
	tween.pause();
	manager.update(10);
	assert.equal(tween.value, 0.25, 'paused tweens do not advance');
	tween.resume();
	manager.update(0.75);
	assert.equal(tween.finished, true);
	assert.equal(manager.length, 0);

	const killed = manager.add({ from: 0, to: 1, duration: 1 });
	killed.kill();
	assert.equal(manager.length, 0);
	assert.equal(killed.finished, true);
});

test('TweenManager: validates options and supports Engine attach', () => {
	const manager = new TweenManager();
	assert.throws(() => manager.add({ to: 1, duration: 0 }), /duration/);
	assert.throws(() => manager.add({ to: 1, delay: -1 }), /delay/);
	assert.throws(() => manager.add({ to: 1, easing: 'nope' }), /easing/);
	assert.throws(() => manager.add({ duration: 1 }), /to|object/);

	const engine = new Engine();
	const attached = new TweenManager().attach(engine);
	const tween = attached.add({ from: 0, to: 1, duration: 1 });
	engine.frame(1 / 60);
	assert.ok(tween.progress > 0);
	attached.dispose();
	engine.dispose();
});

test('CameraShake: trauma, decay and camera offset', () => {
	const shake = new CameraShake({ decay: 1, positionAmplitude: 1, rotationAmplitude: 0.1, frequency: 1 });
	assert.equal(shake.trauma, 0);
	shake.addTrauma(0.5);
	assert.equal(shake.trauma, 0.5);
	shake.addTrauma(5);
	assert.equal(shake.trauma, 1, 'trauma is clamped to maxTrauma');

	shake.update(0);
	const camera = new PerspectiveCamera();
	camera.position.set(0, 0, 0);
	camera.rotation.set(0, 0, 0);
	shake.apply(camera);
	assert.ok(camera.position.length() > 0);
	assert.ok(Math.abs(camera.rotation.x) > 0);

	camera.position.set(0, 0, 0);
	camera.rotation.set(0, 0, 0);
	shake.reset();
	shake.apply(camera);
	assert.equal(camera.position.length(), 0);
	assert.equal(camera.rotation.x, 0);
	assert.equal(shake.trauma, 0);

	shake.setTrauma(1);
	shake.update(10);
	assert.equal(shake.trauma, 0);
	assert.throws(() => shake.addTrauma(-1), /trauma/);
	assert.throws(() => shake.setTrauma(NaN), /trauma/);
});

test('WaypointPath: once, loop, pingpong and progress', () => {
	const object = new Object3D();
	let arrived = 0;
	let completed = 0;
	const path = new WaypointPath({
		object,
		speed: 1,
		mode: 'once',
		waypoints: [[0, 0, 0], [2, 0, 0], [2, 0, 2]],
		onArrive: () => arrived++,
		onComplete: () => completed++
	});
	assert.equal(path.length, 4);
	path.update(1);
	assert.deepEqual(object.position.toArray(), [1, 0, 0]);
	path.update(1);
	assert.deepEqual(object.position.toArray(), [2, 0, 0]);
	path.update(1);
	assert.deepEqual(object.position.toArray(), [2, 0, 1]);
	path.update(1);
	assert.deepEqual(object.position.toArray(), [2, 0, 2]);
	assert.equal(path.finished, true);
	assert.equal(arrived, 1);
	assert.equal(completed, 1);
	path.update(1);
	assert.deepEqual(object.position.toArray(), [2, 0, 2], 'finished path stays at the end');
	path.reset();
	assert.deepEqual(object.position.toArray(), [0, 0, 0]);
	assert.equal(path.finished, false);

	const loopObject = new Object3D();
	const loop = new WaypointPath({ object: loopObject, speed: 2, waypoints: [[0, 0, 0], [2, 0, 0]] });
	loop.update(1.5);
	assert.equal(loopObject.position.x, 1, 'loop wraps the path');
	loop.progress = 0.5;
	assert.equal(loopObject.position.x, 1);

	const pingpong = new WaypointPath({
		object: loopObject,
		speed: 1,
		mode: 'pingpong',
		waypoints: [[0, 0, 0], [2, 0, 0]]
	});
	pingpong.update(3);
	assert.equal(loopObject.position.x, 1, 'pingpong reverses at the end');
	assert.throws(() => pingpong.add(null), /точка/);
	assert.throws(() => pingpong.add([Number.NaN, 0, 0]), /конечными/);
	assert.throws(() => { pingpong.progress = 2; }, /progress/);
});

test('NpcController: patrol, chase, lose and return', () => {
	const npc = new Object3D();
	npc.position.set(0, 0, 0);
	const target = new Object3D();
	target.position.set(1, 0, 0);
	const path = new WaypointPath({ object: npc, speed: 1, waypoints: [[0, 0, 0], [2, 0, 0]] });
	const states = [];
	const events = [];
	const controller = new NpcController({
		object: npc,
		path,
		target,
		detectionRange: 2,
		loseRange: 3,
		chaseSpeed: 2,
		returnSpeed: 1,
		arriveDistance: 0.2,
		onStateChange: state => states.push(state)
	});
	controller.addEventListener('statechange', event => events.push(event.state));
	assert.equal(controller.state, 'patrol');

	controller.update(0.5);
	assert.equal(controller.state, 'chase');
	assert.equal(npc.position.x, 1, 'chase moves toward the target');

	target.position.set(5, 0, 0);
	controller.update(0.1);
	assert.equal(controller.state, 'return');
	assert.equal(npc.position.x, 0.9, 'return moves toward the patrol point');
	for (let i = 0; i < 10 && controller.state !== 'patrol'; i++) controller.update(0.2);
	assert.equal(controller.state, 'patrol');
	assert.ok(npc.position.x <= 0.2 + 1e-9);
	assert.deepEqual(states, ['chase', 'return', 'patrol']);
	assert.deepEqual(events, ['chase', 'return', 'patrol']);
});

test('NpcController: cone and line-of-sight filters', () => {
	const npc = new Object3D();
	npc.position.set(0, 0, 0);
	const behind = new Object3D();
	behind.position.set(0, 0, -1);
	const path = new WaypointPath({ object: npc, speed: 1, waypoints: [[0, 0, 0], [2, 0, 0]] });
	const controller = new NpcController({
		object: npc,
		path,
		target: behind,
		detectionRange: 2,
		detectionAngle: 90
	});
	controller.update(0.1);
	assert.equal(controller.state, 'patrol', 'target behind the cone is ignored');
	assert.equal(npc.position.x, 0.1, 'patrol keeps moving');

	const front = new Object3D();
	front.position.set(0, 0, 1);
	const blocked = new NpcController({
		object: npc,
		path,
		target: front,
		detectionRange: 2,
		lineOfSight: () => false
	});
	blocked.update(0.1);
	assert.equal(blocked.state, 'patrol', 'line-of-sight callback blocks detection');
});

test('NpcController: Engine attach advances state', () => {
	const engine = new Engine();
	const npc = new Object3D();
	npc.position.set(0, 0, 0);
	const target = new Object3D();
	target.position.set(1, 0, 0);
	const path = new WaypointPath({ object: npc, speed: 1, waypoints: [[0, 0, 0], [2, 0, 0]] });
	const controller = new NpcController({ object: npc, path, target, detectionRange: 2, chaseSpeed: 2 }).attach(engine);
	engine.frame(0.5);
	assert.equal(controller.state, 'chase');
	controller.dispose();
	engine.dispose();
});
