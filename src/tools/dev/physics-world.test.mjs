import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Box3, PerspectiveCamera, Vector3 } from 'three';
import { Engine, FirstPersonController, PhysicsWorld, TerrainHeightfield } from '../../threeForge.js';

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

test('manual steps run once without consuming frame backlog or fractional time', t => {
	const h = 1 / 64;
	const engine = new Engine({ fixedTimeStep: h, maxSubSteps: 2 });
	t.after(() => engine.dispose());
	const ticks = [], counts = [];
	engine.addSystem({
		fixedUpdate: delta => ticks.push(delta),
		update: () => counts.push(engine.stats.simSteps)
	});
	engine.frame(6 * h).pause().frame(h).step().frame(h).resume();
	assert.deepEqual(ticks, [h, h, h]);
	assert.deepEqual(counts, [2, 0, 1, 0]);
	engine.frame(h / 2).step(3 * h).frame(h / 2);
	assert.deepEqual(ticks, [h, h, h, h, 3 * h, h]);
	assert.equal(engine.simTime, 8 * h);
});

function watchContacts(world) {
	const events = [];
	for (const type of ['contactenter', 'contactstay', 'contactexit']) {
		world.addEventListener(type, event => events.push(event));
	}
	return events;
}

for (const [label, hashThreshold] of [['brute force', Infinity], ['hash', 1]]) {
	test(`${label}: masks are bilateral and sensors report without resolving`, () => {
		const world = new PhysicsWorld({ gravity: v(0, 0, 0), cellSize: 0.25, hashThreshold, hashAwakeMin: 1,
			contactEvents: true, recordContacts: true });
		const events = watchContacts(world);
		const ball = world.addBody({ position: v(-1.05, 0, 0), velocity: v(4, 0, 0), linearDamping: 0,
			collisionGroup: 1, collisionMask: 2 | 4 });
		const wall = world.addBody({ shape: 'box', mass: 0, collisionGroup: 2, collisionMask: 0 });
		const sensor = world.addBody({ mass: 0, sensor: true, collisionGroup: 4, collisionMask: 1 });
		const step = () => world.step(0.025);

		step();
		assert.ok(Math.abs(ball.position.x + 0.95) < 1e-10);
		assert.deepEqual(ball.velocity.toArray(), [4, 0, 0]);
		assert.equal(ball.grounded, false);
		assert.equal(world.contacts.length, 0);
		assert.deepEqual(events.splice(0).map(e => [e.type, e.a, e.b, e.sensor]),
			[['contactenter', ball, sensor, true]]);

		wall.collisionMask = 1;
		ball.collisionMask = 4;
		ball.position.x = -1.05;
		step();
		assert.equal(ball.velocity.x, 4, 'the other mask rejects independently');
		assert.deepEqual(events.splice(0).map(e => e.type), ['contactstay']);

		ball.collisionMask = 2 | 4;
		ball.position.x = -1.05;
		step();
		assert.ok(ball.velocity.x < 0);
		assert.ok(world.contacts.length > 0 && world.contacts.every(c => c.a === wall && c.b === ball));
		assert.deepEqual(events.splice(0).map(e => [e.type, e.b === wall, e.sensor]).sort(),
			[['contactenter', true, false], ['contactstay', false, true]]);

		ball.position.x = -2;
		step();
		assert.deepEqual(events.splice(0).map(e => [e.type, e.sensor]).sort(),
			[['contactexit', false], ['contactexit', true]]);
		step();
		assert.deepEqual(events, []);
	});

	test(`${label}: sleeping contacts persist; removing a sensor does not wake the supported body`, () => {
		const world = new PhysicsWorld({ sleepDelay: 0.05, hashThreshold, hashAwakeMin: 1, contactEvents: true });
		const events = watchContacts(world);
		const floor = world.addBody({ shape: 'box', mass: 0 });
		const ball = world.addBody({ position: v(0, 1, 0) });
		const trigger = world.addBody({ sensor: true, mass: 0, radius: 0.75, position: ball.position });
		for (let i = 0; i < 10; i++) world.step(dt);
		assert.ok(ball.sleeping);
		for (const body of [floor, trigger]) {
			assert.deepEqual(events.filter(e => (e.a === ball && e.b === body) || (e.b === ball && e.a === body)).map(e => e.type),
				['contactenter', ...Array(9).fill('contactstay')]);
		}
		events.length = 0;
		world.removeBody(trigger);
		assert.equal(ball.sleeping, true);
		assert.deepEqual(events, []);
		world.step(dt);
		assert.equal(events.filter(e => e.type === 'contactexit' && e.sensor && e.b === trigger).length, 2);
		assert.equal(ball.sleeping, true);

		events.length = 0;
		const y = ball.position.y;
		world.removeBody(floor);
		assert.equal(ball.sleeping, false);
		world.step(dt);
		assert.ok(ball.position.y < y);
		assert.deepEqual(events.splice(0).map(e => [e.type, e.a, e.b]), [['contactexit', floor, ball]]);
		world.step(dt);
		assert.deepEqual(events, []);
	});
}

test('contact events dispatch after solving and removal in a listener exits on the next step', () => {
	const world = new PhysicsWorld({ contactEvents: true });
	const events = watchContacts(world);
	const floor = world.addBody({ shape: 'box', mass: 0, restitution: 0 });
	const ball = world.addBody({ position: v(0, 1, 0), velocity: v(0, -2, 0) });
	function removeFloor({ a, b }) {
		assert.deepEqual([a, b], [floor, ball]);
		assert.equal(ball.grounded, true);
		assert.equal(ball.velocity.y, 0);
		assert.throws(() => world.step(dt), /рекурсивно/);
		world.removeBody(floor);
	}
	world.addEventListener('contactenter', removeFloor);
	world.step(dt);
	world.removeEventListener('contactenter', removeFloor);
	world.step(0);
	world.enabled = false;
	world.step(dt);
	assert.deepEqual(events.map(e => e.type), ['contactenter']);
	world.enabled = true;
	world.step(dt);
	assert.deepEqual(events.map(e => e.type), ['contactenter', 'contactexit']);

	const sensor = world.addBody({ position: ball.position, mass: 0, sensor: true });
	world.step(dt);
	assert.equal(events.at(-1).b, sensor);
	world.clear();
	world.addBody(ball);
	world.addBody(sensor);
	world.step(dt);
	assert.equal(events.at(-1).type, 'contactenter', 'clear resets history without emitting exits');
	assert.equal(events.length, 4);
});

test('heightfield layers and sensors use the same filtering without solid response for sensors', () => {
	const world = new PhysicsWorld({ contactEvents: true, heightfieldGroup: 2, heightfieldMask: 1,
		gravity: v(0, 0, 0), recordContacts: true });
	world.setHeightfieldGrid(() => 0);
	const events = watchContacts(world);
	const options = { position: v(0, 0.49, 0), velocity: v(0, -1, 0), linearDamping: 0, collisionMask: 2 };
	const solid = world.addBody({ ...options, restitution: 0 });
	const sensor = world.addBody({ ...options, position: v(4, 0.49, 0), sensor: true });
	const rejectedByTerrain = world.addBody({ ...options, position: v(8, 0.49, 0), collisionGroup: 4 });
	const rejectsTerrain = world.addBody({ ...options, position: v(12, 0.49, 0), collisionMask: 4 });
	world.step(dt);
	assert.equal(solid.position.y, 0.5);
	assert.equal(solid.onGroundSurface, true);
	for (const body of [sensor, rejectedByTerrain, rejectsTerrain]) {
		assert.equal(body.position.y, 0.49 - dt);
		assert.equal(body.velocity.y, -1);
		assert.equal(body.onGroundSurface, false);
	}
	assert.ok(world.contacts.length > 0 && world.contacts.every(c => c.a === solid && c.b === null));
	assert.deepEqual(events.splice(0).map(e => [e.type, e.a, e.b, e.sensor]),
		[['contactenter', solid, null, false], ['contactenter', sensor, null, true]]);
	world.setHeightfieldGrid(null);
	world.step(dt);
	assert.deepEqual(events.map(e => [e.type, e.a, e.b]), [['contactexit', solid, null], ['contactexit', sensor, null]]);
});

test('raycast and exact overlapBox apply both group masks, sensor inclusion and self exclusion', () => {
	const world = new PhysicsWorld();
	const queryGroup = 1 << 31;
	const group = 4;
	const sensor = world.addBody({ position: v(2, 0, 0), sensor: true, collisionGroup: group, collisionMask: queryGroup });
	const wrongMask = world.addBody({ position: v(3, 0, 0), collisionGroup: group, collisionMask: 2 });
	const wrongGroup = world.addBody({ position: v(4, 0, 0), collisionGroup: 2, collisionMask: queryGroup });
	const wall = world.addBody({ shape: 'box', mass: 0, position: v(5, 0, 0), collisionGroup: group, collisionMask: queryGroup });
	world.addBody({ position: v(6.4, 0.4, 0.4), collisionGroup: group, collisionMask: queryGroup });
	const direction = v(2, 0, 0);
	const origin = v(0, 0, 0);
	const filter = { collisionGroup: queryGroup, collisionMask: group };
	const box = new Box3(v(0, -1, -1), v(6, 0, 0));
	assert.equal(world.raycast(origin, direction).body, wrongMask);
	const out = { point: v(0, 0, 0) };
	assert.equal(world.raycast(origin, direction, 10, out, filter), out);
	assert.equal(out.body, wall);
	assert.deepEqual([out.distance, out.point.x], [4.5, 4.5]);
	assert.equal(world.raycast(origin, direction, 10, null, { ...filter, includeSensors: true }).body, sensor);
	assert.equal(world.raycast(origin, direction, 5, null, { ...filter, exclude: wall }), null);
	assert.deepEqual(world.overlapBox(box, [], filter), [wall]);
	const overlaps = [wrongGroup];
	assert.equal(world.overlapBox(box, overlaps, { ...filter, includeSensors: true, exclude: wall }), overlaps);
	assert.deepEqual(overlaps, [wrongGroup, sensor]);
});

function capsulePlayer(world, options = {}) {
	const keys = new Set();
	const { capsule, ...settings } = options;
	const player = new FirstPersonController({
		camera: new PerspectiveCamera(), input: { isKeyDown: key => keys.has(key) },
		accel: 100, speed: 2, headBobAmp: 0, ...settings, capsule: { world, ...capsule }
	});
	return { player, keys };
}

function staticBox(world, position, halfExtents, options) {
	return world.addBody({ shape: 'box', mass: 0, position, halfExtents, ...options });
}

function advance(player, steps) {
	for (let i = 0; i < steps; i++) player.update(dt);
}

test('capsule sweeps a thin wall, ignores sensors and masked bodies, and slides diagonally', () => {
	const world = new PhysicsWorld().setHeightfield(() => 0);
	const { player, keys } = capsulePlayer(world, { speed: 90, capsule: { collisionMask: 1 | 2 } });
	staticBox(world, v(-1.5, 1, 0), v(0.01, 1, 5), { sensor: true });
	staticBox(world, v(-1, 1, 0), v(0.01, 1, 5), { collisionGroup: 4 });
	staticBox(world, v(-0.75, 1, 0), v(0.01, 1, 5), { collisionGroup: 2, collisionMask: 2 });
	staticBox(world, v(0, 1, 0), v(0.01, 1, 5), { collisionGroup: 2 });
	player.teleport(-2, undefined, 0);
	advance(player, 1);
	keys.add('KeyD');
	keys.add('KeyS');
	advance(player, 2);
	assert.ok(Math.abs(player.feet.x + 0.361) < 1e-4, player.feet.toArray());
	assert.ok(player.feet.z > 2);
	assert.equal(player.onGround, true);
});

test('capsule uses the rounded volume of sphere obstacles and stops under a low ceiling', () => {
	const world = new PhysicsWorld().setHeightfield(() => 0);
	const { player, keys } = capsulePlayer(world);
	world.addBody({ mass: 0, radius: 0.5, position: v(0, 0.9, 0) });
	player.teleport(-2, 0, 0.8);
	keys.add('KeyD');
	advance(player, 120);
	assert.ok(player.feet.x > 1, `capsule should skirt the sphere: ${player.feet.toArray()}`);
	assert.ok(player.feet.z > 0.84, `grazing hit should deflect: ${player.feet.toArray()}`);
	keys.clear();

	staticBox(world, v(0, 2.15, 3), v(2, 0.15, 2));
	player.teleport(0, 0, 3);
	advance(player, 1);
	keys.add('Space');
	let peak = player.feet.y;
	for (let i = 0; i < 80; i++) {
		player.update(dt);
		peak = Math.max(peak, player.feet.y);
	}
	assert.ok(peak >= 0.195 && peak <= 0.201, peak);
	assert.ok(player.feet.y < 0.002 && player.onGround);
});

test('capsule climbs and descends a walkable slope without losing support, but stops below a steep slope', () => {
	for (const slope of [0.45, 2.5]) {
		const world = new PhysicsWorld().setHeightfieldGrid((x, _z) => Math.max(0, x) * slope);
		const { player, keys } = capsulePlayer(world, { capsule: { maxSlopeAngle: 40 } });
		player.teleport(-0.8, undefined, 0);
		advance(player, 1);
		keys.add('KeyD');
		advance(player, 80);
		if (slope > 1) {
			assert.ok(player.feet.x < 0.1 && player.feet.y < 0.15, player.feet.toArray());
			continue;
		}
		assert.ok(player.feet.x > 1 && player.feet.y > 0.5, player.feet.toArray());
		assert.equal(player.onGround, true);
		keys.delete('KeyD');
		keys.add('KeyA');
		for (let i = 0; i < 80; i++) {
			advance(player, 1);
			assert.equal(player.onGround, true, `downhill tick ${i}: ${player.feet.toArray()}`);
		}
		assert.ok(player.feet.x < -0.5 && player.feet.y < 0.002, player.feet.toArray());
	}
});

test('capsule steps only when both the riser and available headroom permit it', () => {
	for (const [rise, headroom, stepHeight, climbs] of [
		[0.28, null, 0.3, true], [0.4, null, 0.3, false],
		[0.28, 0.1, 0.3, false], [0.08, 0.12, 0.3, true], [0.1, null, 0, false]
	]) {
		const world = new PhysicsWorld().setHeightfield(() => 0);
		staticBox(world, v(1.5, rise * 0.5, 0), v(1.5, rise * 0.5, 2));
		if (headroom !== null) staticBox(world, v(0, 1.8 + headroom + 0.15, 0), v(3, 0.15, 2));
		const { player, keys } = capsulePlayer(world, { capsule: { stepHeight, maxSlopeAngle: 40 } });
		player.teleport(-1.5, 0, 0);
		advance(player, 1);
		keys.add('KeyD');
		advance(player, 80);
		assert.equal(player.onGround, true);
		assert.ok(climbs ? player.feet.x > 0.8 : player.feet.x < 0,
			JSON.stringify({ rise, headroom, stepHeight, feet: player.feet.toArray() }));
		assert.ok(Math.abs(player.feet.y - (climbs ? rise : 0)) < 0.002);
	}
});

test('capsule rides platform translation, falls after removal, and has no implicit floor', () => {
	const world = new PhysicsWorld();
	const support = staticBox(world, v(0, 0.5, 0), v(2, 0.5, 2));
	const { player } = capsulePlayer(world);
	player.teleport(0.5, 1, 0.25);
	advance(player, 1);
	assert.equal(player.onGround, true);
	support.position.add(v(0.5, 0.3, -0.5));
	advance(player, 1);
	assert.ok(player.feet.distanceTo(v(1, 1.301, -0.25)) < 1e-5, player.feet.toArray());
	support.position.y -= 0.5;
	advance(player, 1);
	assert.ok(Math.abs(player.feet.y - 0.801) < 1e-5);
	world.removeBody(support);
	advance(player, 40);
	assert.equal(player.onGround, false);
	assert.ok(player.feet.y < -1);
});

test('attached capsule advances platforms and walking on fixed ticks at different render cadences', () => {
	function simulate(fps) {
		const world = new PhysicsWorld();
		const support = staticBox(world, v(0, -0.5, 0), v(4, 0.5, 4));
		const { player, keys } = capsulePlayer(world);
		player.teleport(0, 0, 0);
		const engine = new Engine({ fixedTimeStep: dt });
		engine.addSystem({ fixedUpdate: h => { support.position.z -= h; world.step(h); } });
		player.attach(engine);
		keys.add('KeyD');
		for (let i = 0; i < fps; i++) engine.frame(1 / fps);
		player.detach();
		engine.dispose();
		return { feet: player.feet.toArray(), camera: player.camera.position.toArray(), onGround: player.onGround };
	}
	const normal = simulate(60);
	assert.equal(normal.onGround, true);
	assert.ok(normal.feet[0] > 1.9 && normal.feet[2] < -0.97);
	for (const fps of [30, 144]) {
		const run = simulate(fps);
		assert.deepEqual(run.feet, normal.feet);
		assert.ok(v(...run.camera).distanceTo(v(...normal.camera)) < 1e-7);
	}
});
