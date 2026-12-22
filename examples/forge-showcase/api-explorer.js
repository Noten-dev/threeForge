/** Читаемый человеком и агентом навигатор того же API.json, который проверяет CI. */
export async function createApiExplorer({ scope, goToZone, zoneErrors }) {
	const controller = new AbortController();
	scope.defer(() => controller.abort());
	const response = await fetch('/src/API.json', { signal: controller.signal });
	if (!response.ok) throw new Error('API.json: HTTP ' + response.status);
	const catalog = await response.json();
	if (scope.disposed) return;
	const root = document.createElement('aside');
	root.id = 'api-explorer'; root.setAttribute('aria-label', 'Справочник API');
	const toggle = document.createElement('button');
	toggle.type = 'button'; toggle.id = 'api-toggle'; toggle.textContent = 'API · справочник';
	toggle.setAttribute('aria-expanded', 'true'); toggle.setAttribute('aria-controls', root.id);
	scope.listen(toggle, 'click', () => {
		root.hidden = !root.hidden; toggle.setAttribute('aria-expanded', String(!root.hidden));
	});
	document.body.append(toggle, root);
	scope.defer(() => { root.remove(); toggle.remove(); });
	function node(tag, text, parent = root) {
		const el = document.createElement(tag);
		if (text !== undefined) el.textContent = text;
		parent.appendChild(el); return el;
	}
	node('h2', 'Движок в одной сцене');
	node('p', catalog.exports.length + ' экспортов · 6 зон + общий мир');
	if (zoneErrors.length) node('p', 'Ошибки сборки: ' + zoneErrors.map(e => e.zone + ': ' + e.message).join('; '));
	const search = node('input'); search.type = 'search'; search.placeholder = 'Найти API или метод…';
	search.setAttribute('aria-label', 'Поиск API');
	const filter = node('select'); filter.setAttribute('aria-label', 'Раздел API');
	node('option', 'Все возможности', filter).value = '';
	for (const f of catalog.features) node('option', f.title, filter).value = f.id;
	const count = node('p'); count.setAttribute('role', 'status');
	const list = node('select'); list.size = 5; list.setAttribute('aria-label', 'Экспорты API');
	const content = node('article');
	const find = query => {
		const q = String(query || '').toLocaleLowerCase();
		return catalog.exports.filter(e => (e.name + ' ' + e.purpose + ' ' + e.reference + ' ' + e.methods.map(m => m.signature).join(' ')).toLocaleLowerCase().includes(q));
	};
	function details(title, text) {
		const el = node('details', undefined, content); node('summary', title, el); node('pre', text, el); return el;
	}
	function show(name, navigate = false) {
		const entry = catalog.exports.find(e => e.name === name);
		if (!entry) return null;
		const feature = catalog.features.find(f => f.id === entry.feature);
		content.replaceChildren(); list.value = name;
		node('h3', entry.name, content);
		node('code', entry.signature || entry.kind, content);
		node('p', entry.purpose.replace(/`/g, ''), content);
		for (const [label, text] of [['Передать', feature.inputs], ['Получить', feature.result], ['Жизненный цикл', feature.lifecycle]]) {
			const p = node('p', undefined, content); node('strong', label + ': ', p); p.append(document.createTextNode(text));
		}
		if (feature.demo) {
			const go = node('a', 'Открыть игровой пример → ' + feature.title, content);
			go.href = '/' + feature.demo; go.target = '_blank'; go.rel = 'noopener';
		} else {
			const go = node('button', 'Показать в сцене → ' + feature.title, content); go.type = 'button';
			go.dataset.zone = feature.zone;
		}
		const links = node('p', undefined, content);
		for (const [title, href] of [['Исходник примера', '/' + (entry.example?.file || feature.source)], ['Контракт и типы', '/src/API.md'], ['Руководство агента', '/src/AGENT_GUIDE.md'], ['JSON', '/src/API.json']]) {
			const a = node('a', title, links); a.href = href; a.target = '_blank'; a.rel = 'noopener'; links.append(' · ');
		}
		if (entry.example) details('Исполняемый код · строка ' + entry.example.line, entry.example.code).open = true;
		else node('p', 'Вспомогательный API: используется системой или доступен для ручной интеграции. Отдельного вызова в сцене нет.', content);
		if (entry.methods.length) details('Публичные методы (' + entry.methods.length + ')', entry.methods.map(m => m.signature + '\n' + (m.description || m.jsdoc || '')).join('\n\n'));
		if (entry.jsdoc) details('Параметры из JSDoc', entry.jsdoc);
		if (entry.reference) details('Полный раздел API.md', entry.reference);
		const url = new URL(location.href); url.searchParams.set('api', name); history.replaceState(null, '', url);
		if (navigate && feature.zone) goToZone(feature.zone);
		return entry;
	}
	function refresh() {
		const results = find(search.value).filter(e => !filter.value || e.feature === filter.value);
		list.replaceChildren();
		for (const e of results) node('option', e.name + (e.example ? ' · пример' : ''), list).value = e.name;
		count.textContent = results.length + ' / ' + catalog.exports.length;
		if (results.length) show(results[0].name); else content.replaceChildren();
	}
	scope.listen(content, 'click', event => {
		const button = event.target.closest('button[data-zone]');
		if (button !== null) goToZone(button.dataset.zone);
	});
	scope.listen(search, 'input', refresh);
	scope.listen(filter, 'change', refresh);
	scope.listen(list, 'change', () => show(list.value));
	const requested = new URLSearchParams(location.search).get('api');
	refresh(); if (requested) show(requested);
	return { catalog, find, show };
}
