/**
 * Headless smoke-тест витрины «Forge Showcase» (без браузера/WebGL).
 * Запуск: npm run showcase   (или node src/tools/dev/smoke-showcase.mjs)
 *
 * Проверяет:
 *  1. acorn-синтаксис entry и 6 модулей зон (sourceType: 'module');
 *  2. статический import зон в Node: meta (id/label/spawn/description) + build();
 *  3. отсутствие запрещённых API: terrain.heightAt, setSunCascadeCount.
 *
 * Модули зон на импорте только объявляют exports — build() не исполняется,
 * поэтому DOM/WebGL не нужен.
 */
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as acorn from 'acorn';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const entryPath = path.join(root, 'examples/forge-showcase.js');
const ZONE_NAMES = ['core', 'lighting', 'weather', 'physics', 'props', 'lab'];
const zonePaths = ZONE_NAMES.map(name => path.join(root, 'examples/forge-showcase/zones', name + '.js'));
const FORBIDDEN = ['terrain.heightAt', 'setSunCascadeCount'];

let failures = 0;
function fail(label, detail) {
	failures++;
	console.error('✗ ' + label + (detail ? ' — ' + detail : ''));
}

// --- 1. acorn: синтаксис entry + зон (без исполнения) --------------------
function parseModule(file) {
	let source;
	try {
		source = fs.readFileSync(file, 'utf8');
	} catch (err) {
		fail('не прочитан файл', path.relative(root, file) + ': ' + (err.message || err));
		return null;
	}
	try {
		acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
	} catch (err) {
		fail('синтаксис', path.relative(root, file) + ': ' + (err.message || err));
		return null;
	}
	return source;
}

const sources = new Map();
for (const name of ['features', 'api-explorer', 'scope']) {
	const file = path.join(root, 'examples/forge-showcase', name + '.js');
	sources.set(file, parseModule(file));
}
sources.set(entryPath, parseModule(entryPath));
const lightingPath = path.join(root, 'examples/lighting-reference.js');
sources.set(lightingPath, parseModule(lightingPath));
const sunsetPath = path.join(root, 'examples/sunset-terrain.js');
sources.set(sunsetPath, parseModule(sunsetPath));
for (const file of zonePaths) sources.set(file, parseModule(file));

// --- 2. Node import зон: meta + build ------------------------------------
// Node не знает import map из HTML — маппим bare-спецификатор 'threeforge'
// на сборку движка через resolve-хук (сами зоны не меняются).
const engineUrl = pathToFileURL(path.join(root, 'src/threeforge-v2_6_0.js')).href;
const hooks = 'export async function resolve(specifier, context, nextResolve) {' +
	' if (specifier === ' + JSON.stringify('threeforge') + ') return { url: ' +
	JSON.stringify(engineUrl) + ', shortCircuit: true };' +
	' return nextResolve(specifier, context); }';
register('data:text/javascript,' + encodeURIComponent(hooks));

function validMeta(meta) {
	return meta !== null && typeof meta === 'object' &&
		typeof meta.id === 'string' && meta.id.length > 0 &&
		typeof meta.label === 'string' && meta.label.length > 0 &&
		typeof meta.description === 'string' &&
		Array.isArray(meta.spawn) && meta.spawn.length >= 2 &&
		Number.isFinite(meta.spawn[0]) && Number.isFinite(meta.spawn[1]);
}

let imported = 0;
for (const file of zonePaths) {
	const rel = path.relative(root, file);
	try {
		const mod = await import(pathToFileURL(file).href);
		if (!validMeta(mod.meta)) fail('meta', rel + ': нужны id/label/spawn/description');
		else if (typeof mod.build !== 'function') fail('build', rel + ': нет функции build');
		else imported++;
	} catch (err) {
		fail('import зоны', rel + ': ' + (err.message || err));
	}
}

// --- 3. запрещённые API в entry + зонах ----------------------------------
for (const token of FORBIDDEN) {
	for (const [file, source] of sources) {
		if (source !== null && source.includes(token)) {
			fail('запрещённый API', path.relative(root, file) + ': ' + token);
		}
	}
}

// --- итог ----------------------------------------------------------------
if (failures > 0) {
	console.error('smoke-showcase FAILED ✗ (' + failures + ' проблем)');
	process.exit(1);
}
console.log('smoke-showcase OK ✓ (' + imported + ' зон)');
