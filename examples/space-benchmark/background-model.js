/** Вне сцены остаются фазы обращения объектов. Полный оборот равен 2^32.
 * Для линейного движения сумма пропущенных приращений вычисляется точно,
 * независимо от того, как Worker объединил поступившие запросы.
 */
export function createBackgroundModel({ count, seed }) {
	const phase = new Uint32Array(count);
	const speed = new Uint32Array(count);
	let checksum = 0, tick = 0;
	for (let i = 0; i < count; i++) {
		// Равномерное распределение по углу с общим сдвигом.
		phase[i] = Math.imul(i, 0x9e3779b1) + seed;
		speed[i] = 1000 + (phase[i] >>> 16);
		checksum = (checksum + phase[i]) >>> 0;
	}

	function advanceGroup(begin, end, period, target) {
		const steps = Math.floor(target / period) - Math.floor(tick / period);
		if (!steps) return;
		for (let i = begin; i < end; i++) {
			const delta = Math.imul(speed[i], steps * period);
			phase[i] += delta;
			checksum = (checksum + delta) >>> 0;
		}
	}

	const near = Math.ceil(count * 0.05), medium = Math.ceil(count * 0.25);
	return target => {
		advanceGroup(0, near, 1, target);
		advanceGroup(near, medium, 4, target);
		advanceGroup(medium, count, 16, target);
		tick = target;
		return { count, checksum };
	};
}
