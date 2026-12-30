import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBattle, planFormation, presets, turnTicks, validBattleSave } from '../../../examples/space-benchmark/battle.js';
import { SaveStore } from '../../threeForge.js';
import { PerspectiveCamera, Scene, Vector3 } from 'three';
import { createFire } from '../../../examples/space-benchmark/fleet.js';
import { createEnvironment } from '../../../examples/space-benchmark/environment.js';

test('Space Benchmark • расстояния, орбиты, свет спутников и наклон колец', () => {
	const scene = new Scene(), camera = new PerspectiveCamera();
	const env = createEnvironment(scene);
	const {star,planets,moons,orbits} = env;
	const radii = planets.map(p=>p.position.distanceTo(star.position));
	assert.equal(Math.max(...radii),env.outerRadius);
	assert.ok(env.outerRadius>=1100);
	const gaps = [];
	for (const [i,p] of planets.entries()) {
		const path = orbits.children[2*i];
		assert.ok(path.position.equals(star.position) && Math.abs(path.scale.x-radii[i])<1e-6);
		assert.ok(p.material.uniforms.lightDir.value.distanceTo(star.position.clone().sub(p.position).normalize())<1e-6);
		for (let j=i+1;j<planets.length;j++) {
			const span = moon=>moon.userData.distance+moon.scale.x;
			assert.ok(Math.abs(radii[i]-radii[j])>span(moons[i])+span(moons[j]));
			gaps.push(p.position.distanceTo(planets[j].position));
		}
	}
	assert.equal(Math.round(Math.min(...gaps)),270);
	assert.equal(Math.round(Math.max(...gaps)),1417);
	const rings = planets.flatMap(p=>p.children.filter(m=>m.geometry.type==='RingGeometry'));
	assert.equal(rings.length,2);
	const axes = ()=>rings.map(m=>m.getWorldDirection(new Vector3()));
	const initial = axes();
	for (const time of [0,38,172]) {
		env.update(time,camera,152);
		assert.ok(axes().every((axis,i)=>axis.distanceTo(initial[i])<1e-6));
		for (const [i,moon] of moons.entries()) {
			assert.ok(Math.abs(moon.position.distanceTo(planets[i].position)-moon.userData.distance)<1e-6);
			const sun = star.position.clone().sub(moon.position).normalize();
			assert.ok(moon.material.uniforms.lightDir.value.distanceTo(sun)<1e-6);
		}
	}
	env.dispose();
	assert.equal(scene.children.length,0);
});

test('Базовый и интенсивный бой • 500 кораблей, четыре секунды, пауза и лимит пула', () => {
	const sim = createBattle(500);
	const scene = new Scene();
	const units = sim.state.ships.map(()=>({position:new Vector3(),scale:1}));
	const standard = createFire(scene,units);
	const intense = createFire(scene,units,true);
	const draw = dt=>{
		for (const ship of sim.state.ships) units[ship.id].position.set(ship.x,0,ship.z);
		for (const fire of [standard,intense]) fire.update(sim,dt,null,{enabled:false});
	};
	for (let i=0;i<240;i++) {
		sim.step();
		draw(sim.fixedTimeStep);
	}
	assert.equal(standard.stats.emitters,91);
	assert.equal(intense.stats.emitters,500);
	assert.ok(intense.stats.impacts>standard.stats.impacts*5);
	const before = intense.stats.impacts;
	for (let i=0;i<10;i++) draw(0);
	assert.equal(intense.stats.impacts,before);
	for (const fire of [standard,intense]) {
		const stats = fire.fx.getStats();
		assert.ok(stats.created<=4096 && stats.dropped===0);
		fire.fx.dispose();
	}
	assert.equal(scene.children.length,0);
});

test('Space Benchmark • проверка кораблей, очереди и активного приказа до загрузки', () => {
	const sim = createBattle(10);
	planFormation(sim);
	const save = () => ({ counts: presets.low, sim: sim.snapshot() });
	assert.ok(validBattleSave(save()));
	for (const patch of [
		s => s.queue[0][1][0].id = 999, s => s.queue[0][1][0].x = '3',
		s => s.state.ships[1].id = 0, s => s.state.ships[1].type = 9,
		s => s.state.ships[1].side = 0, s => s.state.ships[1].z = 1e300,
		s => s.state.ships[1] = null, s => s.queue = [], s => s.queue[0][0]++
	]) {
		const data = save();
		patch(data.sim);
		assert.equal(validBattleSave(data), false);
	}
	sim.execute(turnTicks);
	assert.ok(validBattleSave(save()));
	sim.step(25);
	assert.ok(validBattleSave(save()));
	for (const patch of [{ elapsed: 2 }, { id: 8 }, { x: null }, { startZ: '0' }]) {
		const data = save();
		Object.assign(data.sim.state.ships[0].order, patch);
		assert.equal(validBattleSave(data), false);
	}
});

test('Space Benchmark • обе стороны одновременно меняют курс и завершают манёвр', () => {
	const sim = createBattle(10);
	planFormation(sim);
	const positions = sim.state.ships.map(s => s.x);
	assert.equal(sim.advance(999), 0);
	sim.enqueue({ id: 1, x: 8, z: -16 });
	sim.execute(turnTicks);
	sim.step();
	assert.ok(sim.state.ships.every((s, i) => s.x !== positions[i] && s.order.elapsed === 1));
	sim.step(999);
	assert.equal(sim.phase, 'planning');
	assert.equal(sim.tick, turnTicks);
	assert.equal(sim.state.ships[1].x, 8);
	assert.equal(sim.state.ships[1].z, -16);
});

test('Space Benchmark • снимок плана в SaveStore и одинаковый результат для 2, 30 и 144 Гц', () => {
	const store = new SaveStore({ game: 'tf-test', version: 1, validate: s => s.state.ships.length === 100 });
	const sim = createBattle(100);
	sim.step(23);
	planFormation(sim);
	const save = store.encode(sim.snapshot());
	sim.execute(turnTicks).step(turnTicks);
	for (const fps of [2, 30, 144]) {
		const b = createBattle(100);
		b.restore(store.decode(save)).execute(turnTicks);
		for (let i = 0; i < fps * 3; i++) b.advance(1 / fps);
		assert.deepEqual(b.snapshot(), sim.snapshot());
	}
});

test('Space Benchmark • стресс, 500 объектов и 30 минут модельного времени', () => {
	const sim = createBattle(presets.stress.ships);
	for (let i = 0; i < 600; i++) {
		planFormation(sim);
		sim.execute(turnTicks).step(turnTicks);
	}
	assert.equal(sim.time, 1800);
	assert.equal(sim.pending, 0);
	assert.ok(sim.state.ships.every(s => Number.isFinite(s.x + s.angle + s.z) && !s.order));
});
