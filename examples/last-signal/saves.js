import * as TF from 'threeforge';
import { objective, restoreRun } from './state.js';

const date = new Intl.DateTimeFormat('ru', { dateStyle: 'short', timeStyle: 'short' });

export function createSaveMenu({ actions, on }) {
	const saves = new TF.SaveStore({ game: 'last-signal', version: 1, validate: state => restoreRun(state) !== null });
	const get = id => document.getElementById(id);
	const dialog = get('saves'), status = get('save-status');
	const save = get('save'), load = get('load'), file = get('save-file');
	const download = get('export-save'), upload = get('import-save');
	let selected, busy, available, confirming, session = 0;
	const slots = ['1', '2', '3'].map(id => {
		const row = document.createElement('label');
		const radio = document.createElement('input');
		radio.type = 'radio'; radio.name = 'save-slot'; radio.value = id;
		const number = document.createElement('span');
		number.className = 'option-index';
		number.textContent = '0' + id;
		const summary = document.createElement('span');
		const title = document.createElement('b'), detail = document.createElement('small');
		summary.append(title, detail);
		row.append(radio, number, summary);
		get('slots').append(row);
		const slot = { id, radio, title, detail };
		on(radio, 'change', () => { selected = slot; refresh(); });
		return slot;
	});

	function describe(slot, state) {
		// null — свободно, undefined — запись существует, но не читается.
		slot.occupied = state !== null;
		slot.readable = !!state;
		if (!state) {
			slot.title.textContent = slot.occupied ? 'Не удалось прочитать' : 'Свободно';
			slot.detail.textContent = slot.occupied ? 'Проверьте версию и данные' : '';
			return;
		}
		slot.title.textContent = objective(state)[1];
		const route = state.route === 'clear' ? 'Шлюз' : state.route === 'detour' ? 'Обход' : 'Начало пути';
		slot.detail.textContent = date.format(state.savedAt) + ' · ' + route;
	}

	function refresh(message = '') {
		confirming = false;
		status.textContent = message;
		for (const slot of slots) {
			slot.radio.checked = selected === slot;
			slot.radio.disabled = busy || !available;
		}
		save.textContent = selected.occupied ? 'Перезаписать' : 'Сохранить';
		save.disabled = busy || !available;
		load.disabled = busy || !available || !selected.readable;
		upload.disabled = download.disabled = busy;
	}

	// Закрытый диалог не должен применить запоздавший ответ к другой смене.
	async function perform(operation, apply, failure) {
		if (busy || !dialog.open) return;
		const current = session;
		busy = true;
		refresh('Подождите…');
		let message;
		try {
			const result = await operation();
			if (current === session && dialog.open) message = apply(result);
		} catch (error) {
			message = error.name === 'ConstraintError' ? 'Слот уже занят. Откройте список заново.' : failure;
		} finally {
			if (current === session && dialog.open) {
				busy = false;
				refresh(message);
			}
		}
	}

	function open(canSave) {
		session++;
		busy = available = false;
		save.hidden = download.hidden = !canSave;
		selected = slots[0];
		for (const slot of slots) describe(slot, null);
		dialog.showModal();
		perform(async () => {
			const keys = await saves.list();
			return Promise.all(slots.map(({ id }) =>
				keys.includes(id) ? saves.load(id).catch(() => undefined) : null));
		}, states => {
			available = true;
			slots.forEach((slot, i) => describe(slot, states[i]));
			selected = slots.find(slot => canSave ? !slot.occupied : slot.readable) ?? slots[0];
			return canSave ? 'Запись в браузере или в файл JSON.' : 'Выберите запись или откройте файл JSON.';
		}, 'Слоты в браузере недоступны. Можно использовать файл JSON.');
	}

	function resume(state) {
		if (!state || !actions.restore(state)) return 'Загрузить запись не удалось.';
		dialog.close();
		get('viewport').focus({ preventScroll: true });
	}

	on(get('close-saves'), 'click', () => dialog.close());
	on(save, 'click', () => {
		if (selected.occupied && !confirming) {
			confirming = true;
			save.textContent = 'Подтвердить';
			status.textContent = 'Заменить запись в слоте 0' + selected.id + '?';
			return;
		}
		perform(async () => {
			const state = actions.capture();
			await saves.save(selected.id, state, { overwrite: selected.occupied });
			return state;
		}, state => {
			describe(selected, state);
			return 'Сохранено в слоте 0' + selected.id + '.';
		}, 'Ошибка записи. Попробуйте скачать JSON.');
	});
	on(load, 'click', () => perform(() => saves.load(selected.id), resume, 'Не удалось прочитать слот. Проверьте версию и данные.'));
	on(upload, 'click', () => file.click());
	on(file, 'change', () => {
		const source = file.files[0];
		file.value = '';
		if (!source) return;
		if (source.size > 65536) return refresh('Файл превышает 64 КиБ.');
		perform(async () => saves.decode(await source.text()), resume,
			'Файл повреждён или имеет другую версию. Текущий прогресс не изменился.');
	});
	on(download, 'click', () => {
		const blob = new Blob([saves.encode(actions.capture())], { type: 'application/json' });
		const link = document.createElement('a');
		link.href = URL.createObjectURL(blob);
		link.download = 'last-signal.json';
		link.click();
		setTimeout(() => URL.revokeObjectURL(link.href), 1000);
		refresh('Файл подготовлен.');
	});
	return { open, dispose() { session++; dialog.close(); get('slots').replaceChildren(); } };
}
