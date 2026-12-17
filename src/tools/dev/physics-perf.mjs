/** node src/tools/dev/physics-perf.mjs [npm-prefix-with-rapier3d-compat] */
import { createRequire } from 'node:module';
import { cpus } from 'node:os';
import { resolve } from 'node:path';
import { BoxGeometry, Vector3 } from 'three';
import { PhysicsWorld } from '../../threeForge.js';

const dt = 1 / 60, warmup = 128, samples = 101;
const radius = 3 / 32, halfWall = 1 / 32;
const starts = Array.from({ length: 64 }, (_, i) =>
	new Vector3(-1 / 4, (i % 8 - 3.5) / 2, (Math.floor(i / 8) - 3.5) / 2));
const zero = new Vector3();
const results = [];

// Keep the comparison engine outside the project and the normal test path.
const prefix = process.argv[2];
const rapier = prefix && createRequire(resolve(prefix, 'package.json'))('@dimforge/rapier3d-compat');
if (rapier) await rapier.init();

function forgeScene(shape, substeps) {
	const world = new PhysicsWorld({ gravity: zero });
	world.addBody({ shape: 'box', mass: 0, halfExtents: new Vector3(halfWall, 2, 2), restitution: 0 });
	const halfExtents = new Vector3().setScalar(radius);
	const bodies = starts.map(position => world.addBody({
		shape, position, radius, halfExtents, linearDamping: 0, restitution: 0
	}));
	return {
		reset(velocity) {
			for (let i = 0; i < bodies.length; i++) {
				bodies[i].position.copy(starts[i]);
				bodies[i].velocity.copy(zero);
			}
			world.step(dt);
			for (const body of bodies) body.velocity.copy(velocity);
		},
		advance() {
			for (let i = 0; i < 2 * substeps; i++) world.step(dt / substeps);
		},
		x: i => bodies[i].position.x,
		dispose: () => world.clear()
	};
}

function rapierScene(shape, mesh, ccd) {
	const world = new rapier.World(zero);
	world.timestep = dt;
	// With Rapier 0.21, the body flag alone still allowed clipping in the control run.
	world.integrationParameters.maxCcdSubsteps = ccd ? 1 : 0;
	const { ColliderDesc, RigidBodyDesc, TriMeshFlags } = rapier;
	if (mesh) {
		const wall = new BoxGeometry(2 * halfWall, 4, 4);
		world.createCollider(ColliderDesc.trimesh(wall.attributes.position.array,
			new Uint32Array(wall.index.array), TriMeshFlags.FIX_INTERNAL_EDGES));
		wall.dispose();
	} else {
		world.createCollider(ColliderDesc.cuboid(halfWall, 2, 2));
	}
	const collider = shape === 'sphere' ? ColliderDesc.ball(radius) : ColliderDesc.cuboid(radius, radius, radius);
	collider.setMass(1);
	const desc = RigidBodyDesc.dynamic().lockRotations().setCanSleep(false).setCcdEnabled(ccd);
	const bodies = starts.map(({ x, y, z }) => {
		const body = world.createRigidBody(desc.setTranslation(x, y, z));
		world.createCollider(collider, body);
		return body;
	});
	return {
		reset(velocity) {
			for (let i = 0; i < bodies.length; i++) {
				bodies[i].setTranslation(starts[i], true);
				bodies[i].setLinvel(zero, true);
			}
			world.step();
			for (const body of bodies) body.setLinvel(velocity, true);
		},
		advance() {
			world.step();
			world.step();
		},
		x: i => bodies[i].translation().x,
		dispose: () => world.free()
	};
}

function measure(solver, shape, speed, scene) {
	const velocity = new Vector3(speed, 0, 0);
	const times = [];
	let minHeld = starts.length, maxX = -Infinity;
	try {
		for (let trial = -warmup; trial < samples; trial++) {
			// Clear stale contacts at rest. Time two ticks so both solvers can react to tick one's motion.
			scene.reset(velocity);
			const start = performance.now();
			scene.advance();
			const elapsed = performance.now() - start;
			if (trial < 0) continue;
			times.push(elapsed * 1000);
			let held = 0;
			for (let i = 0; i < starts.length; i++) {
				const x = scene.x(i);
				if (!Number.isFinite(x) || x <= starts[i].x) throw new Error(`${solver}: invalid motion x=${x}`);
				if (x < 0) held++;
				maxX = Math.max(maxX, x);
			}
			minHeld = Math.min(minHeld, held);
		}
	} finally {
		scene.dispose();
	}
	times.sort((a, b) => a - b);
	const micros = p => Math.round(times[Math.ceil(samples * p) - 1] * 10) / 10;
	results.push({ solver, shape, speed, minHeld, maxX, p50us: micros(0.5), p95us: micros(0.95) });
}

for (const shape of ['sphere', 'box']) {
	for (const speed of [11.25, 30]) {
		measure('ThreeForge', shape, speed, forgeScene(shape, 1));
		if (speed === 30) measure('ThreeForge ×5', shape, speed, forgeScene(shape, 5));
		if (!rapier) continue;
		for (const mesh of [false, true]) {
			for (const ccd of [false, true]) {
				measure(`Rapier ${mesh ? 'mesh' : 'box'}${ccd ? ' CCD' : ''}`, shape, speed, rapierScene(shape, mesh, ccd));
			}
		}
	}
}
console.log(JSON.stringify({ node: process.version, cpu: cpus()[0].model, rapier: rapier?.version(),
	bodies: starts.length, dt, ticks: 2, warmup, samples, results }, null, 2));
