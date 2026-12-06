import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createModelSchema } from '../../threeForge.js';

const defaultRoot = fileURLToPath(new URL('../../../catalog/', import.meta.url));
const refPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*@[1-9][0-9]*$/;
const namespace = 'catalog:';
const { depth } = createModelSchema().limits;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasText = value => typeof value === 'string' && value.trim() !== '';

function gltfInput(ref, { file, scene }) {
	return { kind: 'gltf', url: `/catalog/models/${ref}/${file}`, scene };
}

function checkRef(ref) {
	if (typeof ref !== 'string' || !refPattern.test(ref)) {
		throw new Error(`Требуется точная ссылка id@версия, получено: ${JSON.stringify(ref)}`);
	}
	return ref;
}

async function readEntry(root, kind, ref) {
	const file = join(root, kind + 's', checkRef(ref) + '.json');
	const label = `${kind}:${ref}`;
	let entry;
	try { entry = JSON.parse(await readFile(file, 'utf8')); }
	catch (error) {
		if (error.code === 'ENOENT') throw new Error(`Нет записи каталога ${label}`);
		throw new Error(`${label}: ${error.message}`);
	}
	if (!isRecord(entry) || !hasText(entry.title) || !hasText(entry.description)
		|| !Array.isArray(entry.tags) || !entry.tags.every(hasText)) {
		throw new Error(`${label}: требуются title, description и tags`);
	}
	if (Object.hasOwn(entry, 'gltf')) {
		if (kind !== 'model' || ['recipe', 'dependencies', 'materials'].some(key => Object.hasOwn(entry, key))) {
			throw new Error(`${label}: gltf допустим только у модели и несовместим с recipe, dependencies и materials`);
		}
		const { gltf } = entry;
		if (!isRecord(gltf) || Object.keys(gltf).some(key => key !== 'file' && key !== 'scene')
			|| typeof gltf.file !== 'string' || !/\.(gltf|glb)$/i.test(gltf.file)
			|| !gltf.file.split('/').every(part => /^[a-z0-9._-]+$/i.test(part) && part !== '.' && part !== '..')) {
			throw new Error(`${label}: gltf.file должен указывать на относительный .gltf или .glb внутри версии`);
		}
		if (gltf.scene !== undefined && (!Number.isSafeInteger(gltf.scene) || gltf.scene < 0)) {
			throw new Error(`${label}: gltf.scene должен быть целым неотрицательным индексом`);
		}
		return entry;
	}
	if (!isRecord(entry.recipe)) throw new Error(`${label}: требуется объект recipe или gltf`);
	if (entry.dependencies !== undefined && !isRecord(entry.dependencies)) throw new Error(`${label}: dependencies должен быть объектом`);
	return entry;
}

export async function searchModelCatalog(query, root = defaultRoot) {
	const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
	const matches = [];
	for (const kind of ['model', 'component']) {
		const directory = join(root, kind + 's');
		for (const file of (await readdir(directory)).sort()) {
			if (!file.endsWith('.json')) continue;
			const ref = file.slice(0, -5);
			const { title, description, tags, gltf } = await readEntry(root, kind, ref);
			const target = kind === 'model' ? ref : `${kind}:${ref}`;
			const format = gltf ? gltf.file.slice(gltf.file.lastIndexOf('.') + 1).toLowerCase() : 'recipe';
			const haystack = [kind, format, ref, title, description, ...tags].join(' ').toLowerCase();
			if (terms.every(term => haystack.includes(term))) {
				const entry = { ref: target, kind, format, title, description, tags, preview: join(directory, ref + '.png') };
				if (gltf) {
					const { url, scene } = gltfInput(ref, gltf);
					entry.source = { url, scene };
				}
				matches.push(entry);
			}
		}
	}
	return matches;
}

export async function readCatalogModel(target, root = defaultRoot) {
	const component = target.startsWith('component:');
	const entry = component ? undefined : await readEntry(root, 'model', target);
	if (entry?.gltf) return gltfInput(target, entry.gltf);
	return { kind: 'recipe', recipe: await expandCatalogRecipe(target, root, entry) };
}

export async function readCatalogRecipe(target, root = defaultRoot) {
	const input = await readCatalogModel(target, root);
	if (input.kind !== 'recipe') throw new Error(`${target}: export доступен только для JSON-рецептов; путь к файлу glTF указан в search`);
	return input.recipe;
}

async function expandCatalogRecipe(target, root, entry) {
	const components = Object.create(null);
	const materials = Object.create(null);
	const active = new Set();

	function bindMaterial(spec, palette, location) {
		if (!palette || typeof spec !== 'string') return spec;
		if (!palette.has(spec)) throw new Error(`${location}: не объявлен материал ${JSON.stringify(spec)}`);
		return palette.get(spec);
	}

	// Данные прочитаны для этой сборки. Переименовываем ссылки, не затрагивая ID и пути правок.
	function bindPart(part, aliases, palette, location, level = 1) {
		if (level > depth) throw new Error(`${location}: превышен лимит глубины деталей (${depth})`);
		if (!isRecord(part)) return; // Структуру детали проверяет валидатор движка.
		if (Object.hasOwn(part, 'use')) {
			if (!aliases.has(part.use)) throw new Error(`${location}: не объявлен компонент ${JSON.stringify(part.use)}`);
			part.use = aliases.get(part.use);
		}
		if (palette && Object.hasOwn(part, 'material')) part.material = bindMaterial(part.material, palette, location);
		if (palette && isRecord(part.overrides)) for (const patch of Object.values(part.overrides)) {
			if (isRecord(patch) && Object.hasOwn(patch, 'material')) patch.material = bindMaterial(patch.material, palette, location);
		}
		if (Array.isArray(part.parts)) for (const child of part.parts) bindPart(child, aliases, palette, location, level + 1);
	}

	async function bindDependencies(entry) {
		const aliases = new Map();
		for (const [alias, ref] of Object.entries(entry.dependencies ?? {})) {
			aliases.set(alias, await loadComponent(checkRef(ref)));
		}
		return aliases;
	}

	async function loadComponent(ref) {
		const key = namespace + ref;
		if (Object.hasOwn(components, key)) return key;
		if (active.has(ref)) throw new Error(`Цикл компонентов каталога: ${[...active, ref].join(' → ')}`);
		if (active.size >= depth) throw new Error(`Превышен лимит глубины зависимостей (${depth}): ${ref}`);
		active.add(ref);
		const entry = await readEntry(root, 'component', ref);
		const aliases = await bindDependencies(entry);
		const palette = new Map();
		if (entry.materials !== undefined && !isRecord(entry.materials)) throw new Error(`${ref}: materials должен быть объектом`);
		for (const [name, material] of Object.entries(entry.materials ?? {})) {
			const qualified = `${key}:${name}`;
			palette.set(name, qualified);
			materials[qualified] = material;
		}
		bindPart(entry.recipe, aliases, palette, ref);
		components[key] = entry.recipe;
		active.delete(ref);
		return key;
	}

	function checkLocalNames(record, label) {
		if (!isRecord(record)) throw new Error(`${label}: ожидается объект`);
		for (const name of Object.keys(record)) {
			if (name.startsWith(namespace)) throw new Error(`${label}: префикс ${namespace} зарезервирован`);
		}
	}

	if (target.startsWith('component:')) {
		const ref = checkRef(target.slice('component:'.length));
		const use = await loadComponent(ref);
		return { name: ref, anchor: 'base', materials, components, parts: [{ id: ref.split('@')[0], use }] };
	}
	const ref = target;
	const { recipe } = entry;
	if (Object.hasOwn(recipe, 'preset')) throw new Error(`${ref}: опубликованный рецепт не может зависеть от preset`);
	const aliases = await bindDependencies(entry);
	if (recipe.components !== undefined) {
		checkLocalNames(recipe.components, `${ref}.components`);
		for (const name of Object.keys(recipe.components)) {
			if (aliases.has(name)) throw new Error(`${ref}: повторяющийся псевдоним ${name}`);
			aliases.set(name, name);
		}
		for (const part of Object.values(recipe.components)) bindPart(part, aliases, null, ref);
		Object.assign(components, recipe.components);
	}
	if (recipe.materials !== undefined) {
		checkLocalNames(recipe.materials, `${ref}.materials`);
		Object.assign(materials, recipe.materials);
	}
	if (Array.isArray(recipe.parts)) for (const part of recipe.parts) bindPart(part, aliases, null, ref);
	if (Object.keys(components).length) recipe.components = components;
	if (Object.keys(materials).length) recipe.materials = materials;
	return recipe;
}
