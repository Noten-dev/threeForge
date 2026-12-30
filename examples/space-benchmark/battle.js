/** Данные стенда. Этот модуль запускается и без браузера. Все координаты логики в XZ. */
import * as TF from '../../src/threeForge.js';

export const presets = {
	low:    { ships: 10,  rocks: 100,   particles: 1000,   background: 100 },
	medium: { ships: 50,  rocks: 1000,  particles: 5000,   background: 1000 },
	high:   { ships: 100, rocks: 2000,  particles: 20000,  background: 10000 },
	stress: { ships: 500, rocks: 10000, particles: 100000, background: 50000 }
};

export const turnTicks = 180;

export function createBattle(count, seed = 42) {
	const random = TF.createPRNG(seed);
	const ships = Array.from({ length: count }, (_, id) => {
		const side = id % 2 ? -1 : 1;
		const x = -side * (id < 2 ? 18 : 6 + random() * 40);
		let z = id < 2 ? side * 22 : (random() - .5) * 70;
		if (id >= 2 && Math.abs(x + side * 18) < 7 && Math.abs(z - side * 22) < 6) z -= side * 10;
		const offset = random() * Math.PI * 2;
		return { id, side, type: id < 2 || id % 17 === 0 ? 2 : id % 3 === 0 ? 1 : 0,
			x, z, angle: side === 1 ? 0 : Math.PI, homeX: x - 5 * Math.sin(offset),
			homeZ: z - 3 * Math.sin(2 * offset), offset, order: null };
	});
	return new TF.Simulation({
		state: { ships }, seed,
		resolve(before, { id, x, z }) {
			const ship = before.ships[id];
			return { id, startX: ship.x, startZ: ship.z, x, z, elapsed: 0 };
		},
		commit(state, results) {
			// Если один и тот же корабль переназначен, действует последняя команда.
			for (const result of results) state.ships[result.id].order = result;
		},
		update(state, dt, sim) {
			for (const s of state.ships) {
				const order = s.order;
				if (order) {
					const t = ++order.elapsed / turnTicks;
					const k = t * t * (3 - 2 * t);
					s.x = order.startX + (order.x - order.startX) * k;
					s.z = order.startZ + (order.z - order.startZ) * k;
					s.angle = Math.atan2(order.z - order.startZ, order.x - order.startX);
					if (t >= 1) {
						s.homeX = s.x; s.homeZ = s.z;
						s.offset = -sim.time * .35;
						s.order = null;
					}
				} else {
					const a = sim.time * .35 + s.offset;
					s.x = s.homeX + 5 * Math.sin(a);
					s.z = s.homeZ + 3 * Math.sin(2 * a);
					const target = Math.atan2(-.5 * s.z + 7 * Math.sin(a), s.side * 34);
					const delta = target - s.angle;
					s.angle += Math.atan2(Math.sin(delta), Math.cos(delta)) * Math.min(1, dt * 5);
				}
			}
		}
	});
}

/** Оба фланга сближаются, сохраняя строй. Пользователь может уточнить отдельные цели. */
export function planFormation(sim) {
	sim.plan().clear();
	for (const ship of sim.state.ships) {
		sim.enqueue({ id: ship.id, x: ship.x * .72, z: ship.z * .8 + ship.side * 4 });
	}
}
