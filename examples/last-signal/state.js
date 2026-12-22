import { VALLEY } from './route.js';

export const MAX_PITCH = 1.52;

const lines = {
	arrival: { speaker: 'Лев', text: 'Мира, это Северный створ. Назови мне что-нибудь, чего нет на карте.' },
	start: { speaker: 'Мира', text: 'Пахнет свежим деревом. Даже под дождём. Иду к мерной рейке, на север.' },
	gauge: { speaker: 'Лев', text: 'Плюс тридцать четыре сантиметра… Слышу реку через твою рацию. Проверь шлюз; реле найдёшь у служебного поста.' },
	clear: { speaker: 'Мира', text: 'Лебёдка держит. Затор снят, пройду напрямую. Запиши: шлюз открыт вручную.' },
	detour: { speaker: 'Лев', text: 'Обход — по оранжевым вехам с востока. Там осталась метка прежнего смотрителя. Потом держи к служебному посту.' },
	mark: { speaker: 'Мира', text: 'На камне «1987». Выше сегодняшней воды. Это не просто зарубка.' },
	father: { speaker: 'Лев', text: 'Её оставил мой отец. Тогда связь тоже легла. Он стоял там, где ты сейчас.' },
	relay: { speaker: 'Мира', text: 'Контакты сухие. Реле у меня. Поднимаюсь к вышке.' },
	tower: { speaker: 'Лев', text: 'Принято, Мира. Нижний кордон выводит людей на верхнюю дорогу. Можешь выключить рацию.' },
};

export const prompts = {
	gauge: 'Снять показание', gate: 'Осмотреть лебёдку', mark: 'Прочитать отметку',
	relay: 'Забрать реле', tower: 'Отправить отчёт',
};

export function createRun() {
	return { phase: 'intro', route: null, mark: false, log: [], journal: [] };
}

export function advance(run, action) {
	const { phase } = run;
	let said;
	if (phase === 'intro' && action === 'start') {
		run.phase = 'gauge'; said = [lines.arrival, lines.start];
	} else if (phase === 'gauge' && action === 'gauge') {
		run.phase = 'gate'; said = [lines.gauge];
	} else if (phase === 'gate' && (action === 'clear' || action === 'detour')) {
		run.route = action; run.phase = 'relay'; said = [lines[action]];
	} else if (run.route === 'detour' && !run.mark && (phase === 'relay' || phase === 'tower') && action === 'mark') {
		run.mark = true; said = [lines.mark, lines.father];
	} else if (phase === 'relay' && action === 'relay') {
		run.phase = 'tower'; said = [lines.relay];
	} else if (phase === 'tower' && action === 'tower') {
		run.phase = 'ending'; said = [lines.tower];
	} else return false;
	run.journal.push(action);
	run.log.push(...said);
	return true;
}

// Сохраняем ID действий и объектов, а не переведённые реплики или ссылки на меши.
export function captureProgress(run, controller, detourReached) {
	return {
		savedAt: Date.now(), phase: run.phase, route: run.route, detourReached,
		journal: run.journal.slice(), feet: controller.feet.toArray(),
		yaw: controller.yaw % (2 * Math.PI), pitch: controller.pitch,
	};
}

export function insideValley(x, y, z) {
	return Math.abs(x) <= 62 && z >= -92 && z <= 48 && y >= VALLEY.waterLevel - 4 && y <= VALLEY.amplitude;
}

/** Восстановить только сюжет. До завершения проверки живая сцена не меняется. */
export function restoreRun({ savedAt, phase, route, detourReached, journal, feet, yaw, pitch }) {
	if (!Number.isSafeInteger(savedAt) || savedAt < 0 || !Number.isFinite(new Date(savedAt).getTime())
		|| !Array.isArray(feet) || feet.length !== 3 || !feet.every(Number.isFinite) || !insideValley(...feet)
		|| !Number.isFinite(yaw) || Math.abs(yaw) > 2 * Math.PI || !Number.isFinite(pitch) || Math.abs(pitch) > MAX_PITCH
		|| typeof detourReached !== 'boolean' || !Array.isArray(journal) || journal.length > 5) return null;
	const run = createRun();
	for (const action of journal) if (!advance(run, action)) return null;
	if (phase !== run.phase || route !== run.route || phase === 'intro' || phase === 'ending') return null;
	if (route !== 'detour' && detourReached) return null;
	if (route === 'detour' && !detourReached && (run.mark || phase === 'tower')) return null;
	return run;
}

export function objective(run) {
	switch (run.phase) {
		case 'gauge': return [1, 'Снимите отметку воды', 'Идите на север от кордона по тропе к мерной рейке.', 'gauge'];
		case 'gate': return [2, 'Проверьте шлюз', 'Узнайте, можно ли пройти через завал. Осмотрите лебёдку.', 'gate'];
		case 'relay': return [3, 'Найдите запасное реле', run.route === 'clear'
			? 'Короткий путь открыт. Держите к служебному посту.'
			: 'Возвращайтесь к развилке у рейки и держите восточных вех. Старую отметку можно осмотреть по пути.', 'relay'];
		case 'tower': return [4, 'Выйдите в эфир', 'Поднимитесь к ретранслятору на гребне и передайте отчёт.', 'tower'];
		case 'ending': return [5, 'Сигнал принят', 'Нижний кордон выходит на верхнюю дорогу.', 'tower'];
		default: return [1, 'Примите смену', 'Проверьте молчащий мерный створ.', 'spawn'];
	}
}

export function report(run) {
	if (run.phase !== 'ending') return '';
	const crossing = run.route === 'clear' ? 'Затор снят лебёдкой, шлюз открыт вручную.' : 'Состояние шлюза не изменено; пройден восточный обход.';
	const witness = run.mark ? ' Сверено с исторической отметкой 1987 года: сегодняшняя вода ниже.' : '';
	return `Уровень воды: +34 см. ${crossing}${witness} Ретранслятор в строю. Нижний кордон подтвердил выход на верхнюю дорогу.`;
}
