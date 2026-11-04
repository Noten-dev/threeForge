/** Правила экспедиции без DOM/WebGL. Сохранение — только завершённые руны. */
export const RUNES = [
	{ name: 'Роща эха', element: 'Рост', color: 0x8cf0b2, x: -42, z: -35, weather: 'clear', time: 10, enemies: 2 },
	{ name: 'Зеркальный берег', element: 'Прилив', color: 0x68d9ef, x: 45, z: -30, weather: 'rain', time: 16, enemies: 3 },
	{ name: 'Пепельный круг', element: 'Пламя', color: 0xffad68, x: 65, z: 36, weather: 'clear', time: 18.1, enemies: 3 },
	{ name: 'Белое безмолвие', element: 'Мороз', color: 0xc4cfff, x: -48, z: 45, weather: 'snow', time: 21, enemies: 3 },
	{ name: 'Шпиль бури', element: 'Гроза', color: 0xd4a0ff, x: 0, z: -78, weather: 'storm', time: 23, enemies: 4 }
];
export const SAVE_KEY = 'threeforge.echo-forge.v1';
export function createRun(saved = null) {
	const claimed = saved?.version === 1 && Array.isArray(saved.claimed)
		? [...new Set(saved.claimed.filter(i => Number.isInteger(i) && i >= 0 && i < RUNES.length))] : [];
	return { phase: 'menu', claimed, health: 100, energy: 100, kills: 0, elapsed: 0,
		active: -1, remaining: 0, attackCooldown: 0, pulseCooldown: 0, hurtCooldown: 0 };
}
export function enterRune(run, index) {
	if (run.phase !== 'playing' || run.active !== -1 || run.claimed.includes(index) || !RUNES[index]) return false;
	run.active = index;
	run.remaining = RUNES[index].enemies;
	return true;
}
export function defeatEnemy(run) {
	if (run.phase !== 'playing' || run.active < 0 || run.remaining <= 0) return false;
	run.remaining--;
	run.kills++;
	return true;
}
export function claimRune(run, index) {
	if (run.phase !== 'playing' || run.active !== index || run.remaining !== 0 || run.claimed.includes(index)) return false;
	run.claimed.push(index);
	run.active = -1;
	run.health = Math.min(100, run.health + 35);
	run.energy = 100;
	return true;
}
export function win(run) {
	if (run.phase !== 'playing' || run.claimed.length !== RUNES.length) return false;
	run.phase = 'won';
	return true;
}
export function damage(run, amount) {
	if (run.phase !== 'playing' || run.hurtCooldown > 0) return false;
	run.health = Math.max(0, run.health - amount);
	run.hurtCooldown = 0.85;
	if (run.health === 0) run.phase = 'dead';
	return true;
}
export function tickRun(run, dt) {
	if (run.phase !== 'playing') return;
	run.elapsed += dt;
	run.energy = Math.min(100, run.energy + dt * 9);
	for (const key of ['attackCooldown', 'pulseCooldown', 'hurtCooldown']) run[key] = Math.max(0, run[key] - dt);
}
export function saveRun(run) { return { version: 1, claimed: [...run.claimed] }; }
