import { createSaveMenu } from './saves.js';

const SVG = 'http://www.w3.org/2000/svg';
const directions = ['С', 'СВ', 'В', 'ЮВ', 'Ю', 'ЮЗ', 'З', 'СЗ'];
const siteNotes = {
	spawn: 'Нижний кордон и начало тропы. Здесь Мира приняла смену.',
	gauge: 'Рейка мерного створа показывает уровень воды независимо от датчиков.',
	gate: 'Шлюз на основной тропе. Пунктиром отмечен восточный обход.',
	mark: 'Старая наблюдательная точка на восточной тропе.',
	relay: 'Служебный пост на месте, где обе тропы снова сходятся.',
	tower: 'Ретранслятор на гребне. Отсюда можно связаться с нижним кордоном.',
};

const mapX = x => 158 + x * 3.6;
const mapY = z => 282 + z * 3.6;
const degrees = angle => (angle % 360 + 360) % 360;

function svg(tag, attributes) {
	const node = document.createElementNS(SVG, tag);
	for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
	return node;
}

function setText(node, value) {
	if (node.textContent !== value) node.textContent = value;
}

export function createInterface({ actions, sites, mainTrail, eastTrail }) {
	const get = id => document.getElementById(id);
	const body = document.body;
	const viewport = get('viewport');
	const intro = get('intro');
	const start = get('start');
	const hud = get('hud');
	const chapter = get('chapter');
	const stages = get('stages').children;
	const objective = get('objective');
	const objectiveDetail = get('objective-detail');
	const bearing = get('bearing');
	const distance = get('distance');
	const goalArrow = get('goal-arrow');
	const radio = get('radio');
	const speaker = get('speaker');
	const radioText = get('radio-text');
	const interact = get('interact');
	const prompt = get('prompt');
	const capture = get('capture');
	const mapPanel = get('map-panel');
	const closeMap = get('close-map');
	const map = get('map');
	const mapPlayer = get('atlas-player');
	const mapSites = get('atlas-sites');
	const mapKicker = get('map-kicker');
	const mapSite = get('map-site');
	const mapDetail = get('map-detail');
	const journal = get('journal-log');
	const journalEmpty = get('journal-empty');
	const choice = get('choice');
	const clear = get('choose-clear');
	const briefings = get('briefings');
	const briefing = briefings.firstElementChild;
	const pause = get('pause');
	const resume = get('resume');
	const restart = get('restart');
	const ending = get('ending');
	const report = get('report');
	const reportRoute = get('report-route');
	const reportMark = get('report-mark');
	const signoff = get('signoff');
	const pauseMap = get('pause-map');
	const quality = get('quality');
	const mute = get('mute');
	const hideInterface = get('hide-interface');
	const showInterface = get('show-interface');
	const events = new AbortController();
	const on = (target, type, listener) => target.addEventListener(type, listener, { signal: events.signal });
	const saves = createSaveMenu({ actions, on });
	const focus = node => node.focus({ preventScroll: true });
	const moves = new Map();
	const held = new Map();
	const siteNodes = new Map();
	const entries = [];
	let view, screen, selected, paintedSelection, paintedTarget, lastLog;
	let lastChapter, lastHeading, lastDistance, lastArrow, lastMapX, lastMapY, lastMapHeading;
	let lookPointer = null, lookX, lookY;

	const points = trail => trail.map(([x, z]) => `${mapX(x)},${mapY(z)}`).join(' ');
	get('atlas-main').setAttribute('points', points(mainTrail));
	get('atlas-east').setAttribute('points', points(eastTrail));
	for (const [id, { x, z, label }] of Object.entries(sites)) {
		const node = svg('g', {
			class: 'map-site', transform: `translate(${mapX(x)} ${mapY(z)})`,
			role: 'button', tabindex: '0', 'aria-label': label, 'aria-pressed': 'false',
		});
		const caption = svg('text', { class: 'site-label', x: '13', y: '4', 'aria-hidden': 'true' });
		caption.textContent = label;
		node.append(
			svg('rect', { class: 'site-hit', x: '-14', y: '-14', width: '28', height: '28' }),
			svg('circle', { class: 'site-ring', r: '10' }),
			svg('path', { class: 'site-center', d: 'M0-5 5 0 0 5-5 0Z' }),
			caption,
		);
		const select = () => {
			selected = selected === id ? null : id;
			paintMap();
		};
		on(node, 'click', select);
		on(node, 'keydown', event => {
			if (event.key !== 'Enter' && event.key !== ' ') return;
			event.preventDefault();
			if (!event.repeat) select();
		});
		siteNodes.set(id, node);
		mapSites.append(node);
	}

	function paintMap() {
		const { position: [x, z], target, route, detail, distance, bearing } = view;
		const heading = Math.round(degrees(bearing));
		const px = Math.round(mapX(x)), py = Math.round(mapY(z));
		if (lastMapX !== px || lastMapY !== py || lastMapHeading !== heading) {
			mapPlayer.setAttribute('transform', `translate(${px} ${py}) rotate(${heading})`);
			lastMapX = px;
			lastMapY = py;
			lastMapHeading = heading;
		}
		const id = selected ?? target;
		if (target !== paintedTarget) {
			siteNodes.get(paintedTarget)?.classList.remove('is-target');
			siteNodes.get(target).classList.add('is-target');
			paintedTarget = target;
		}
		if (id !== paintedSelection) {
			const old = siteNodes.get(paintedSelection);
			old?.classList.remove('is-selected');
			old?.setAttribute('aria-pressed', 'false');
			const next = siteNodes.get(id);
			next.classList.add('is-selected');
			next.setAttribute('aria-pressed', 'true');
			paintedSelection = id;
		}
		if (map.dataset.route !== (route ?? '')) map.dataset.route = route ?? '';
		const site = sites[id];
		const meters = Math.round(id === target ? distance : Math.hypot(site.x - x, site.z - z));
		setText(mapKicker, `${id === target ? 'ТЕКУЩАЯ ЦЕЛЬ' : 'ТОЧКА МАРШРУТА'} / ${meters} м`);
		setText(mapSite, site.label);
		setText(mapDetail, id === target && detail ? detail : siteNotes[id]);
	}

	function paintJournal(log, opened) {
		if (lastLog === log && entries.length === log.length) {
			if (opened) journal.scrollTop = journal.scrollHeight;
			return;
		}
		lastLog = log;
		let common = 0;
		while (common < entries.length && common < log.length && entries[common].speaker === log[common].speaker && entries[common].text === log[common].text) common++;
		if (common === entries.length && common === log.length) {
			if (opened) journal.scrollTop = journal.scrollHeight;
			return;
		}
		const follow = opened || journal.scrollHeight - journal.scrollTop - journal.clientHeight < 4;
		while (entries.length > common) {
			journal.lastElementChild.remove();
			entries.pop();
		}
		for (; common < log.length; common++) {
			const entry = log[common];
			const row = document.createElement('li');
			const name = document.createElement('b');
			const line = document.createElement('p');
			name.textContent = entry.speaker;
			line.textContent = entry.text;
			row.append(name, line);
			journal.append(row);
			entries.push(entry);
		}
		journalEmpty.hidden = log.length !== 0;
		journal.hidden = log.length === 0;
		if (follow) journal.scrollTop = journal.scrollHeight;
	}

	function finishMove(event) {
		const button = moves.get(event.pointerId);
		if (!button) return;
		moves.delete(event.pointerId);
		const count = held.get(button) - 1;
		if (count) {
			held.set(button, count);
		} else {
			held.delete(button);
			delete button.dataset.held;
			actions.move(button.dataset.move, false);
		}
	}

	function resetInput() {
		lookPointer = null;
		for (const button of held.keys()) {
			delete button.dataset.held;
			actions.move(button.dataset.move, false);
		}
		moves.clear();
		held.clear();
	}

	function photo(hidden, restoreFocus = true) {
		if (hidden) body.dataset.photo = 'true';
		else delete body.dataset.photo;
		briefings.hidden = hidden || (screen !== 'pause' && screen !== 'ending');
		showInterface.hidden = !hidden;
		if (restoreFocus) focus(hidden ? showInterface : hideInterface);
	}

	function render(next) {
		view = next;
		const entered = screen !== view.screen;
		if (entered) {
			const first = screen === undefined;
			screen = view.screen;
			body.dataset.screen = screen;
			photo(false, false);
			if (screen !== 'playing') resetInput();
			intro.hidden = screen !== 'intro';
			hud.hidden = screen !== 'playing';
			mapPanel.hidden = screen !== 'map';
			choice.hidden = screen !== 'choice';
			pause.hidden = resume.hidden = pauseMap.hidden = screen !== 'pause';
			hideInterface.hidden = screen !== 'pause' && screen !== 'ending';
			ending.hidden = screen !== 'ending';
			briefing.setAttribute('aria-labelledby', screen === 'ending' ? 'ending-title' : 'pause-title');
			if (first) {
				get('start-label').textContent = 'Принять смену';
				start.disabled = get('intro-saves').disabled = false;
			}
			if (screen === 'map') {
				selected = null;
				mapPanel.scrollTop = 0;
				focus(closeMap);
			} else if (screen === 'playing') focus(viewport);
			else if (screen === 'pause') focus(resume);
			else if (screen === 'choice') focus(clear);
			else if (screen === 'ending') focus(restart);
			else if (!first) focus(start);
		}

		setText(objective, view.objective);
		setText(objectiveDetail, view.detail);
		if (view.chapter !== lastChapter) {
			lastChapter = view.chapter;
			chapter.textContent = `0${view.chapter}`;
			for (let i = 0; i < stages.length; i++) stages[i].dataset.status = i + 1 < view.chapter ? 'done' : i + 1 === view.chapter ? 'current' : 'future';
		}
		if (screen === 'playing') {
			const heading = Math.round(degrees(view.bearing)) % 360;
			const meters = Math.round(view.distance);
			const site = sites[view.target];
			const arrow = meters === 0 ? 0 : Math.round(degrees(Math.atan2(site.x - view.position[0], view.position[1] - site.z) * 180 / Math.PI - view.bearing));
			if (heading !== lastHeading) {
				bearing.textContent = `${directions[Math.round(heading / 45) % 8]} ${String(heading).padStart(3, '0')}°`;
				lastHeading = heading;
			}
			if (meters !== lastDistance) {
				distance.textContent = `${meters} м`;
				lastDistance = meters;
			}
			if (arrow !== lastArrow) {
				goalArrow.style.rotate = `${arrow}deg`;
				lastArrow = arrow;
			}
			interact.hidden = !view.prompt;
			if (view.prompt) setText(prompt, view.prompt);
			radio.hidden = !view.radio;
			if (view.radio) {
				setText(speaker, view.radio.speaker);
				setText(radioText, view.radio.text);
			}
			capture.hidden = view.locked;
		} else if (screen === 'map') {
			paintMap();
			paintJournal(view.log, entered);
		} else if (screen === 'pause') {
			if (quality.value !== view.quality) quality.value = view.quality;
			if (mute.checked !== view.muted) mute.checked = view.muted;
		} else if (screen === 'ending') {
			setText(report, view.report);
			setText(reportRoute, view.route === 'clear' ? 'Шлюз расчищен' : 'Восточный обход');
			setText(reportMark, view.mark ? 'Отмечена' : 'Не осмотрена');
			const finalLine = view.log.at(-1);
			setText(signoff, `${finalLine.speaker}: «${finalLine.text}»`);
		}
	}

	on(start, 'click', () => actions.start());
	on(get('intro-saves'), 'click', () => saves.open(false));
	on(get('pause-saves'), 'click', () => saves.open(screen === 'pause'));
	on(get('pause-button'), 'click', () => actions.pause());
	on(resume, 'click', () => actions.resume());
	on(restart, 'click', () => actions.restart());
	on(get('map-button'), 'click', () => actions.map());
	on(pauseMap, 'click', () => actions.map());
	on(closeMap, 'click', () => actions.map());
	on(interact, 'click', () => actions.interact());
	on(clear, 'click', () => actions.choose('clear'));
	on(get('choose-detour'), 'click', () => actions.choose('detour'));
	on(quality, 'change', () => actions.quality(quality.value));
	on(mute, 'change', () => actions.mute(mute.checked));
	on(capture, 'click', () => {
		actions.lock();
		focus(viewport);
	});
	on(hideInterface, 'click', () => photo(true));
	on(showInterface, 'click', () => photo(false));
	on(viewport, 'click', event => {
		if (screen === 'playing' && !view.locked && (!event.pointerType || event.pointerType === 'mouse')) actions.lock();
	});
	on(viewport, 'pointerdown', event => {
		if (screen !== 'playing' || event.pointerType === 'mouse' || lookPointer !== null) return;
		lookPointer = event.pointerId;
		lookX = event.clientX;
		lookY = event.clientY;
		viewport.setPointerCapture(lookPointer);
	});
	on(viewport, 'pointermove', event => {
		if (event.pointerId !== lookPointer) return;
		const dx = event.clientX - lookX, dy = event.clientY - lookY;
		lookX = event.clientX;
		lookY = event.clientY;
		if (dx || dy) actions.look(dx, dy);
	});
	const finishLook = event => {
		if (event.pointerId === lookPointer) lookPointer = null;
	};
	for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) on(viewport, type, finishLook);

	for (const button of hud.querySelectorAll('[data-move]')) {
		on(button, 'pointerdown', event => {
			if (screen !== 'playing' || event.button !== 0 || moves.has(event.pointerId)) return;
			event.preventDefault();
			button.setPointerCapture(event.pointerId);
			moves.set(event.pointerId, button);
			const count = held.get(button) ?? 0;
			held.set(button, count + 1);
			if (!count) {
				button.dataset.held = 'true';
				actions.move(button.dataset.move, true);
			}
		});
		for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) on(button, type, finishMove);
	}
	on(window, 'blur', resetInput);
	on(document, 'visibilitychange', () => {
		if (document.hidden) resetInput();
	});

	return {
		viewport,
		render,
		get savesOpen() { return get('saves').open; },
		dispose() {
			events.abort();
			saves.dispose();
			resetInput();
			mapSites.replaceChildren();
			journal.replaceChildren();
			delete body.dataset.photo;
		},
	};
}
