export const VALLEY = { waterLevel: .48, amplitude: 122 };

export const SITES = {
	spawn: { x: 0, z: 28, label: 'Кордон' },
	gauge: { x: 0, z: 10, label: 'Мерный створ' },
	gate: { x: 5, z: -13, label: 'Шлюз' },
	mark: { x: 19, z: -21, label: 'Старая отметка' },
	relay: { x: -8, z: -32, label: 'Служебный пост' },
	tower: { x: 8, z: -63, label: 'Вышка' },
};

const node = ({ x, z }) => [x, z];
const { spawn, gauge, gate, mark, relay, tower } = SITES;
export const MAIN_TRAIL = [spawn, gauge, gate, relay, tower].map(node);
export const EAST_TRAIL = [node(gauge), [18, 1], node(mark), [12, -34], node(relay)];
