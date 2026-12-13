/** Точные сигнатуры из AST + ручной API.md + связи с исполняемым Showcase.
 * Не меняет API.md и не выводит типы/дефолты из эвристик. --check только сравнивает.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parse } from 'acorn';
import { features, featureFor } from '../../../examples/forge-showcase/features.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const engineFile = 'src/threeForge.js';
const source = fs.readFileSync(path.join(root, engineFile), 'utf8');
const docs = fs.readFileSync(path.join(root, 'src/API.md'), 'utf8');
const engineVersion = fs.readFileSync(path.join(root, 'src/VERSION'), 'utf8').trim();
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
if (!engineVersion || manifest.version !== engineVersion || lock.version !== engineVersion ||
	lock.packages?.['']?.version !== engineVersion) {
	throw new Error('Версии в package.json и package-lock.json должны совпадать с src/VERSION.');
}
const comments = [];
const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true,
	onComment: (block, text, start, end) => { if (block && text.startsWith('*')) comments.push({ text, start, end }); } });
const textOf = node => source.slice(node.start, node.end);
const jsdoc = node => {
	const c = comments.findLast(c => c.end <= node.start);
	return c && !source.slice(c.end, node.start).trim()
		? c.text.split('\n').map(line => line.replace(/^\s*\*\s?/, '')).join('\n').trim() : '';
};
function walk(node, visit, parents = []) {
	if (!node || typeof node !== 'object' || !node.type) return;
	visit(node, parents);
	for (const value of Object.values(node)) {
		if (Array.isArray(value)) for (const child of value) walk(child, visit, [...parents, node]);
		else if (value?.type) walk(value, visit, [...parents, node]);
	}
}
const declarations = new Map();
for (const node of ast.body) {
	if (node.type === 'VariableDeclaration') for (const d of node.declarations) declarations.set(d.id.name, { node: d.init, declaration: node });
	if (node.type === 'FunctionDeclaration') declarations.set(node.id.name, { node, declaration: node });
}
const sections = [...docs.matchAll(/^### (.+)\n([\s\S]*?)(?=^#{1,3} |$(?![\s\S]))/gm)]
	.map(m => ({ heading: m[1], text: m[2].trim() }));
// Grouped exports use a table row, a list item or a named paragraph instead of a heading.
const entries = new Map();
for (const match of docs.matchAll(/^(?:\| |- )`(\w+)(?=\(|`)[^\n]*(?:\n  [^\n]+)*/gm)) {
	entries.set(match[1], match[0]);
}
for (const match of docs.matchAll(/^`(\w+)`: [^\n]+(?:\n[^\n]+)*/gm)) {
	entries.set(match[1], match[0]);
}
function reference(name) {
	const section = sections.find(s => s.heading === name) || sections.find(s => new RegExp('\\b' + name + '(?:$|\\b)').test(s.heading));
	if (section) return section.text;
	return entries.get(name);
}
const examples = new Map();
const files = [...new Set(features.map(f => f.source))];
for (const file of files) {
	const code = fs.readFileSync(path.join(root, file), 'utf8');
	walk(parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true }), (node, parents) => {
		if (node.type !== 'NewExpression' && node.type !== 'CallExpression') return;
		const c = node.callee;
		const name = c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' && c.object.name === 'TF' ? c.property.name
			: c.type === 'MemberExpression' && c.object.type === 'MemberExpression' && c.object.object.name === 'TF' ? c.object.property.name : null;
		if (!declarations.has(name) || examples.has(name)) return;
		const statement = parents.findLast(p => p.type === 'VariableDeclaration' || p.type === 'ExpressionStatement') || node;
		const snippet = code.slice(statement.start, statement.end);
		examples.set(name, { file, line: node.loc.start.line, code: snippet.length <= 4500 ? snippet : code.slice(node.start, node.end) });
	});
}
function callable(node, name, doc = '') {
	return {
		name, signature: name + '(' + node.params.map(textOf).join(', ') + ')',
		parameters: node.params.map(p => ({ source: textOf(p), hasDefault: p.type === 'AssignmentPattern', rest: p.type === 'RestElement' })),
		jsdoc: doc,
		line: node.loc.start.line
	};
}
const exports = ast.body.filter(n => n.type === 'ExportNamedDeclaration').flatMap(n => n.specifiers).map(spec => {
	const name = spec.exported.name;
	const { node, declaration } = declarations.get(spec.local.name);
	const feature = featureFor(name);
	const group = features.find(f => f.id === feature);
	const kind = node.type === 'ClassExpression' ? 'class' : /Function/.test(node.type) ? 'function'
		: node.type === 'ObjectExpression' ? 'object' : node.type === 'TemplateLiteral' ? 'glsl' : 'constant';
	const ref = reference(name);
	if (!ref) throw new Error(`В src/API.md отсутствует справка для ${name}`);
	const narrative = ref.split(/\n\s*\n/).find(p => p && !/^[*|>#`-]/.test(p) && !p.includes('@param')) || jsdoc(declaration).split('\n\n')[0];
	const entry = { name, kind, feature, purpose: narrative || (kind === 'glsl' ? 'Строка GLSL: ' : 'Данные/помощник: ') + name + '. ' + group.purpose,
		source: { file: engineFile, line: declaration.loc.start.line },
		jsdoc: jsdoc(declaration), reference: ref,
		example: examples.get(name) || null,
		coverage: examples.has(name) ? 'direct-call' : 'supporting-api',
		methods: [] };
	if (kind === 'function') Object.assign(entry, callable(node, name, entry.jsdoc));
	if (kind === 'class') {
		for (const method of node.body.body) {
			if (method.type !== 'MethodDefinition' || method.key.name.startsWith('_')) continue;
			const m = callable(method.value, method.key.name, jsdoc(method));
			m.kind = method.kind; m.static = method.static;
			const row = ref.split('\n').find(line => line.startsWith('| `') && new RegExp('`(?:get |set )?' + m.name + '\\(').test(line));
			m.description = row ? row.split('` | ')[1]?.replace(/\s*\|$/, '') || '' : m.jsdoc;
			if (method.kind === 'constructor') entry.signature = 'new ' + name + '(' + method.value.params.map(textOf).join(', ') + ')';
			entry.methods.push(m);
		}
	}
	if (kind === 'object') {
		entry.keys = node.properties.map(p => p.key?.name).filter(Boolean);
		entry.methods = node.properties.filter(p => p.method).map(p => callable(p.value, p.key.name, jsdoc(p)));
		for (const m of entry.methods) {
			const row = ref.split('\n').find(line => line.startsWith('| `' + m.name + '('));
			m.description = row ? row.split('` | ')[1]?.replace(/\s*\|$/, '') || '' : m.jsdoc;
		}
	}
	// Фасады возвращают объект system: его методы также публичный контракт.
	if (name === 'createTerrainSystem' || name === 'createSkySystem' || name === 'createEnvironmentLighting') {
		walk(node.body, (n) => {
			if (n.type !== 'VariableDeclarator' || n.id.name !== 'system' || n.init?.type !== 'ObjectExpression') return;
			walk(n.init, p => {
				if (p.type === 'Property' && p.method) {
					const method = callable(p.value, p.key.name, jsdoc(p));
					const row = ref.split('\n').find(line => line.startsWith('| `' + method.name + '('));
					method.description = row ? row.split('` | ')[1]?.replace(/\s*\|$/, '') || '' : method.jsdoc;
					entry.methods.push(method);
				}
			});
		});
	}
	return entry;
});
const output = JSON.stringify({ schemaVersion: 1, engineVersion, engine: engineFile, three: '0.186.0',
	sourceSha256: createHash('sha256').update(source).digest('hex'),
	conventions: { time: 'seconds', angles: 'radians unless explicitly documented otherwise',
		coordinates: 'Y up; X/Z ground plane; world units conventionally metres',
		coverage: 'direct-call = исполняемый вызов в сцене; supporting-api = вспомогательный API/шейдер/константа, не отдельная демонстрация',
		parameters: 'source — синтаксис параметра; hasDefault — наличие default в объявлении. Отсутствие default не доказывает обязательность: семантика и поля options описаны в reference/jsdoc и features.inputs' },
	features, exports }, null, 2) + '\n';
const outPath = path.join(root, 'src/API.json');
if (process.argv.includes('--check')) {
	if (!fs.existsSync(outPath) || fs.readFileSync(outPath, 'utf8') !== output) {
		console.error('API.json устарел. Выполните npm run docs:build'); process.exitCode = 1;
	} else console.log('API catalog OK:', exports.length, 'exports,', exports.reduce((n, e) => n + e.methods.length, 0), 'constructor/method signatures');
} else {
	fs.writeFileSync(outPath, output);
	console.log('Written src/API.json:', exports.length, 'exports');
}
