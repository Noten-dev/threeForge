import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { PhysicsWorld, AudioManager, InputManager } from '../../threeForge.js';

test('deep sphere-box contact preserves bounce over solver iterations', () => {
	const world = new PhysicsWorld({ gravity: new Vector3(), iterations: 12 });
	world.addBody({ shape: 'box', mass: 0, halfExtents: new Vector3(5, 0.5, 5), restitution: 0.5 });
	const ball = world.addBody({ position: new Vector3(0, 1.08, 0), velocity: new Vector3(0, -10, 0), restitution: 0.5, linearDamping: 0 });
	world.step(0.016);
	assert.ok(ball.velocity.y > 4.9, `bounce velocity: ${ball.velocity.y}`);
});

for (const shape of ['sphere', 'box']) {
	// A centre travelling along +X overlaps the wall only for -1/8 < x < 1/8.
	function shoot(speed, steps = 1) {
		const world = new PhysicsWorld({ gravity: new Vector3(), recordContacts: true, contactEvents: true });
		world.addBody({ shape: 'box', mass: 0, halfExtents: new Vector3(1 / 32, 2, 2), restitution: 0 });
		const body = world.addBody({
			shape, radius: 3 / 32, halfExtents: new Vector3().setScalar(3 / 32),
			position: new Vector3(-1 / 4, 0, 0), velocity: new Vector3(speed, 0, 0),
			linearDamping: 0, restitution: 0
		});
		let entered = false;
		world.addEventListener('contactenter', () => { entered = true; });
		for (let i = 0; i < steps; i++) world.step(1 / (60 * steps));
		return { x: body.position.x, vx: body.velocity.x, entered, resolved: world.contacts.length > 0 };
	}

	test(`${shape}: crossing the thin wall midplane changes the direction of discrete resolution`, () => {
		// The integrated centre lands 1/64 before or after x = 0, still inside the wall.
		const near = shoot(15 - 60 / 64);
		assert.ok(near.resolved && near.entered && near.x < -1 / 64);
		assert.equal(near.vx, 0);
		const far = shoot(15 + 60 / 64);
		assert.ok(far.resolved && far.entered && far.x > 1 / 64);
		assert.equal(far.vx, 15 + 60 / 64, 'the nearest exit is already on the far side');
	});

	test(`${shape}: thin-wall tangency emits an event but a complete crossing goes unnoticed`, () => {
		assert.deepEqual(shoot(7.5), { x: -1 / 8, vx: 7.5, entered: true, resolved: false });
		assert.deepEqual(shoot(22.5), { x: 1 / 8, vx: 22.5, entered: true, resolved: false });
		assert.deepEqual(shoot(30), { x: 1 / 4, vx: 30, entered: false, resolved: false });
		const split = shoot(30, 5);
		assert.ok(split.entered && split.x < 0, 'shorter steps sample the incoming side');
		assert.equal(split.vx, 0);
	});
}

test('wakeRegion only wakes overlapping dynamic bodies and clear releases hash references', () => {
	const world = new PhysicsWorld();
	const near = world.addBody({ position: new Vector3(1, 0, 0) });
	const far = world.addBody({ position: new Vector3(20, 0, 0) });
	near.sleeping = far.sleeping = true;
	world.wakeRegion(0, 0, 1);
	assert.equal(near.sleeping, false);
	assert.equal(far.sleeping, true);
	world.hash.insert(near);
	world.clear();
	assert.equal(world.hash.map.size, 0);
});

test('audio listener follows its object on update', () => {
	const audio = new AudioManager();
	const listener = { positionX: {}, positionY: {}, positionZ: {}, forwardX: {}, forwardY: {}, forwardZ: {} };
	audio.ctx = { listener };
	audio.setListener({ position: new Vector3(2, 3, 4) });
	audio.update();
	assert.equal(listener.positionX.value, 2);
	audio.listener.position.x = 7;
	audio.update();
	assert.equal(listener.positionX.value, 7);
});

test('context menu is suppressed only within enabled input target', () => {
	const target = {};
	const input = new InputManager({ contains: node => node === target });
	let prevented = 0;
	const event = node => ({ target: node, preventDefault: () => prevented++ });
	input._onContext(event({}));
	input._onContext(event(target));
	input.enabled = false;
	input._onContext(event(target));
	assert.equal(prevented, 1);
});

test('frame statistics use elapsed time without simulation clamp', async () => {
	const { Engine } = await import('../../threeForge.js');
	const engine = new Engine();
	engine.frame(1);
	assert.equal(engine.stats.fps, 1);
	assert.equal(engine.elapsed, engine.maxFrameDelta);
	let disposed = 0;
	engine.addEventListener('dispose', () => disposed++);
	engine.dispose();
	assert.equal(disposed, 1);
	assert.equal(engine.hasEventListener('dispose', () => {}), false);
	assert.deepEqual(engine._listeners, {});
});

test('input attach clears pressed state after systems and detach stops cleanup', async () => {
	const { Engine } = await import('../../threeForge.js');
	const engine = new Engine();
	const input = new InputManager();
	input.bind('jump', 'Space').attach(engine);
	let seen = false;
	engine.addSystem({ update: () => { seen = input.isPressed('jump'); } });
	input._onKeyDown({ code: 'Space', repeat: false });
	engine.frame(0.016);
	assert.equal(seen, true);
	assert.equal(input.isPressed('jump'), false);
	input.detach();
	input._onKeyDown({ code: 'Space', repeat: false });
	engine.frame(0.016);
	assert.equal(input.isPressed('jump'), true);
	input.dispose();
	engine.dispose();
});

test('first person controller uses analog axes and look speed', async () => {
	const { FirstPersonController } = await import('../../threeForge.js');
	const { PerspectiveCamera } = await import('three');
	const values = { moveX: 0.5, moveZ: 0, lookX: 0.5, lookY: 0 };
	const input = { enabled: true, isKeyDown: () => false, axis: name => values[name] };
	const controller = new FirstPersonController({ camera: new PerspectiveCamera(), input, accel: 100, headBobAmp: 0 });
	controller.update(0.1);
	assert.equal(controller.yaw, -0.1);
	assert.ok(Math.abs(Math.hypot(controller.velocity.x, controller.velocity.z) - controller.speed / 2) < 1e-8);
});

test('pointer lock promise rejection is handled', async () => {
	const input = new InputManager({ requestPointerLock: () => Promise.reject(new Error('denied')) });
	input.lockPointer();
	await new Promise(resolve => setImmediate(resolve));
	input.dispose();
});

test('showcase keyboard axis preserves forward and backward motion', async () => {
	const { FirstPersonController } = await import('../../threeForge.js');
	const { PerspectiveCamera } = await import('three');
	const input = new InputManager();
	input.bindAxis('moveZ', 'KeyW', 'KeyS');
	const ctl = new FirstPersonController({ camera: new PerspectiveCamera(), input, accel: 100 });
	input._onKeyDown({ code: 'KeyW', repeat: false });
	ctl.update(0.1);
	assert.ok(ctl.feet.z < 0);
	input._onKeyUp({ code: 'KeyW' });
	input._onKeyDown({ code: 'KeyS', repeat: false });
	ctl.update(0.1);
	assert.ok(ctl.velocity.z > 0);
	input.dispose();
});

test('drag to look starts only on input element and stops on release', async () => {
	const { FirstPersonController } = await import('../../threeForge.js');
	const { PerspectiveCamera } = await import('three');
	const canvas = { contains: node => node === canvas };
	const input = new InputManager(canvas);
	const ctl = new FirstPersonController({ camera: new PerspectiveCamera(), input, dragToLook: true });
	input._onMouseDown({ button: 0, target: {} });
	input._onMouseMove({ movementX: 10, movementY: 0 });
	ctl.update(0.016);
	assert.equal(ctl.yaw, 0);
	input._onMouseUp({ button: 0 });
	input.endFrame();
	input._onMouseDown({ button: 0, target: canvas });
	input._onMouseMove({ movementX: 10, movementY: 0 });
	ctl.update(0.016);
	assert.ok(ctl.yaw < 0);
	input._onMouseUp({ button: 0 });
	assert.equal(input._lookDrag, false);
	input.dispose();
});

test('Engine.addSystem ignores duplicate registrations', async () => {
	const { Engine } = await import('../../threeForge.js');
	const engine = new Engine();
	const system = { update() {} };
	engine.addSystem(system, 1);
	engine.addSystem(system, 5);
	assert.equal(engine.systems.length, 1);
	assert.equal(engine.systems[0].priority, 1, 'первая регистрация сохраняет приоритет');
	engine.removeSystem(system);
	assert.equal(engine.systems.length, 0);
	engine.dispose();
});
