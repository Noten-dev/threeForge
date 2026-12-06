import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { Engine, PhysicsWorld, TerrainHeightfield } from '../../threeForge.js';

const dt = 1 / 60;
const v = (x, y, z) => new Vector3(x, y, z);

function state(body) {
	return {
		position: body.position.toArray(), previous: body.prevPosition.toArray(), velocity: body.velocity.toArray(),
		grounded: body.grounded, onGroundSurface: body.onGroundSurface, sleeping: body.sleeping
	};
}

for (const [left, right] of [['sphere', 'sphere'], ['sphere', 'box'], ['box', 'sphere'], ['box', 'box']]) {
	test(`${left}/${right}: tangency and bounce across a negative cell boundary agree in both broadphases`, () => {
		function run(hashThreshold) {
			const world = new PhysicsWorld({ gravity: v(0, 0, 0), cellSize: 1,
				hashThreshold, hashAwakeMin: 1, recordContacts: true });
			const options = { restitution: 0.5, friction: 0, linearDamping: 0 };
			const a = world.addBody({ ...options, shape: left, position: v(-2.625, 0, -4.25), velocity: v(4, 0, 0) });
			const b = world.addBody({ ...options, shape: right, position: v(-1.375, 0, -4.25), velocity: v(-4, 0, 0) });
			world.step(1 / 32);
			assert.equal(world.contacts.length, 0, 'tangency is not penetration');
			assert.equal(a.velocity.x, 4);
			assert.equal(b.velocity.x, -4);
			world.step(1 / 32);
			assert.deepEqual(a.velocity.toArray(), [-2, 0, 0]);
			assert.deepEqual(b.velocity.toArray(), [2, 0, 0]);
			assert.ok(b.position.x - a.position.x > 0.99, 'solver removes the overlap to within slop');
			assert.ok(world.contacts.some(c => c.depth > 0 && Math.abs(c.normal.x) === 1 &&
				((c.a === a && c.b === b) || (c.a === b && c.b === a))));
			world.step(1 / 32);
			assert.equal(world.contacts.length, 0, 'old contacts are not retained after separation');
			return [state(a), state(b)];
		}
		assert.deepEqual(run(0), run(512));
	});
}

test('coincident stationary spheres separate without a spurious impulse', () => {
	const world = new PhysicsWorld({ gravity: v(0, 0, 0) });
	const fixed = world.addBody({ mass: 0, radius: 0.75, position: v(-3, 0, -4) });
	const ball = world.addBody({ radius: 0.5, position: fixed.position });
	world.step(dt);
	assert.ok(ball.position.distanceTo(fixed.position) >= 1.24, `ball: ${ball.position.toArray()}`);
	assert.deepEqual(ball.velocity.toArray(), [0, 0, 0]);
	assert.deepEqual(fixed.position.toArray(), [-3, 0, -4]);
});

test('spheres whose centers coincide after integration still bounce back to their incoming sides', () => {
	const world = new PhysicsWorld({ gravity: v(0, 0, 0) });
	const options = { radius: 0.125, restitution: 0.5, linearDamping: 0 };
	const a = world.addBody({ ...options, position: v(-2.125, 0, 0), velocity: v(4, 0, 0) });
	const b = world.addBody({ ...options, position: v(-1.875, 0, 0), velocity: v(-4, 0, 0) });
	world.step(1 / 32);
	assert.ok(b.position.x - a.position.x > 0.24);
	assert.equal(a.velocity.x, -2);
	assert.equal(b.velocity.x, 2);
});

for (const [label, axis, offset, sign, grounded] of [
	['inside near +X', 'x', 1.875, 1, false],
	['inside near -Z', 'z', -1.875, -1, false],
	['exactly on +Y', 'y', 2, 1, true]
]) {
	test(`sphere ${label}: resolves along the nearest box face`, () => {
		const world = new PhysicsWorld({ gravity: v(0, 0, 0) });
		const center = v(-5, 0, -6);
		world.addBody({ shape: 'box', mass: 0, halfExtents: v(2, 2, 2), position: center });
		const position = center.clone();
		position[axis] += offset;
		const ball = world.addBody({ position });
		world.step(dt);
		const displacement = ball.position.clone().sub(center);
		assert.ok(displacement[axis] * sign >= 2.49, `sphere: ${ball.position.toArray()}`);
		displacement[axis] = 0;
		assert.deepEqual(displacement.toArray(), [0, 0, 0], 'no sideways correction');
		assert.equal(ball.grounded, grounded);
	});
}

for (const source of ['analytic heightfield', 'heightfield grid']) {
	test(`${source}: spheres and boxes settle on a slope in negative coordinates`, () => {
		const world = new PhysicsWorld({ gravity: v(0, -10, 0), recordContacts: true });
		const height = (x, z) => 2 + 0.12 * x - 0.08 * z;
		const grid = source === 'heightfield grid';
		const fallback = (x, z) => height(x, z) - 4;
		world.setHeightfield(grid ? fallback : height);
		if (grid) world.setHeightfieldGrid(new TerrainHeightfield({ source: height, cellSize: 2 }));
		const bodies = ['sphere', 'box'].map((shape, i) => {
			const x = -6.75 + i * 3, z = -4.25;
			const support = shape === 'sphere' ? 0.6 : 0.8;
			return { x, z, support, body: world.addBody({ shape, position: v(x, height(x, z) + support + 1, z),
				radius: 0.6, halfExtents: v(0.5, 0.8, 0.5), restitution: 0, friction: 0.9 }) };
		});
		const landed = new Set();
		function settle(surface) {
			for (let i = 0; i < 180; i++) {
				world.step(dt);
				for (const c of world.contacts) {
					assert.equal(c.b, null);
					assert.ok(c.normal.x < -0.1 && c.normal.y > 0.98 && c.normal.z > 0.07);
					assert.ok(Math.abs(c.point.y - surface(c.point.x, c.point.z)) < 1e-10);
					landed.add(c.a);
				}
			}
			for (const { body, x, z, support } of bodies) {
				assert.ok(landed.has(body), `${body.shape}: generated a terrain contact`);
				assert.ok(body.grounded && body.onGroundSurface && body.sleeping, `${body.shape}: at rest`);
				assert.deepEqual(body.velocity.toArray(), [0, 0, 0]);
				assert.ok(Math.hypot(body.position.x - x, body.position.z - z) < 0.2, `${body.shape}: no downhill drift`);
				assert.ok(Math.abs(body.position.y - support - surface(body.position.x, body.position.z)) < 0.01,
					`${body.shape}: correct support height`);
			}
		}
		settle(height);
		if (grid) {
			world.setHeightfieldGrid(null);
			landed.clear();
			for (const { x, z } of bodies) world.wakeRegion(x, z, 0.5);
			settle(fallback);
		}
	});
}

test('PhysicsWorld ignores invalid deltas and clamps one step without banking the excess', () => {
	const world = new PhysicsWorld({ gravity: v(0, 0, 0), maxStep: 1 / 16 });
	const body = world.addBody({ velocity: v(8, 0, 0), linearDamping: 0 });
	const before = state(body);
	for (const h of [0, -1, NaN, Infinity]) world.step(h);
	assert.deepEqual(state(body), before);
	world.step(1);
	assert.equal(body.position.x, 0.5);
	world.step(1 / 32);
	assert.equal(body.prevPosition.x, 0.5);
	assert.equal(body.position.x, 0.75);
});

test('fixed-step collisions and motion are unchanged at 30, 60 and 144 render FPS or uneven cadence', () => {
	const seconds = 3;
	function run(deltas) {
		const engine = new Engine();
		const world = new PhysicsWorld({ gravity: v(0, -10, 0), recordContacts: true });
		world.setHeightfield(() => -1);
		world.addBody({ shape: 'box', mass: 0, position: v(-4, 0, -2), halfExtents: v(0.5, 1, 1), restitution: 0.5 });
		const ball = world.addBody({ position: v(-6.5, 1, -2), velocity: v(4, 0, 0), restitution: 0.4 });
		const timeline = [];
		let sawWall = false, sawGround = false;
		engine.addSystem({ fixedUpdate(h) {
			if (timeline.length === 60) ball.applyImpulse(v(-0.75, 4, 0));
			world.step(h);
			for (const contact of world.contacts) {
				if (contact.b === null) sawGround = true;
				else sawWall = true;
			}
			timeline.push(state(ball));
		} });
		for (const delta of deltas) engine.frame(delta);
		engine.dispose();
		assert.ok(sawWall && sawGround, 'trajectory exercises body and terrain collisions');
		return timeline;
	}
	const frames = fps => Array(seconds * fps).fill(1 / fps);
	const baseline = run(frames(60));
	assert.equal(baseline.length, seconds * 60);
	for (const rate of [30, 144]) {
		const actual = run(frames(rate));
		assert.equal(actual.length, baseline.length, `fixed step count at ${rate} FPS`);
		assert.deepEqual(actual, baseline, `trajectory at ${rate} FPS`);
	}
	const uneven = Array.from({ length: seconds * 30 }, () => [dt / 2, dt / 2, dt]).flat();
	assert.deepEqual(run(uneven), baseline, 'alternating short and long frames');
});

test('engine waits for a complete fixed step and bounds catch-up after a stall', () => {
	const h = 1 / 64;
	const engine = new Engine({ fixedTimeStep: h, maxSubSteps: 2, maxFrameDelta: 6 * h });
	const world = new PhysicsWorld({ gravity: v(0, 0, 0) });
	const body = world.addBody({ velocity: v(1, 0, 0), linearDamping: 0 });
	engine.addSystem({
		fixedUpdate: step => world.step(step),
		update: (_delta, alpha) => assert.ok(alpha >= 0 && alpha <= 1, `interpolation alpha ${alpha}`)
	});
	engine.frame(0.75 * h);
	assert.equal(body.position.x, 0);
	engine.frame(0.25 * h);
	assert.equal(body.position.x, h);
	engine.frame(10 * h);
	assert.equal(body.position.x, 3 * h);
	engine.frame(h);
	assert.equal(body.position.x, 5 * h, 'only one step of backlog was carried over');
	engine.frame(0);
	assert.equal(body.position.x, 5 * h, 'no remaining backlog');
	engine.dispose();
});
