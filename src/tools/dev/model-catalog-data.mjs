import { link, lstat, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createModelSchema, validateModelPrefab, validateModelRecipe } from '../../threeForge.js';

const defaultRoot = fileURLToPath(new URL('../../../catalog/', import.meta.url));
const refPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*@[1-9][0-9]*$/;
const namespace = 'catalog:';
const { depth } = createModelSchema().limits;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasText = value => typeof value === 'string' && value.trim() !== '';

function checkMetadata(entry, label) {
	if (!isRecord(entry) || !hasText(entry.title) || !hasText(entry.description)
		|| !Array.isArray(entry.tags) || !entry.tags.every(hasText)) {
		throw new Error(`${label}: требуются title, description и tags`);
	}
}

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
	checkMetadata(entry, label);
	if (kind === 'prefab') {
		for (const key of Object.keys(entry)) {
			if (!['title', 'description', 'tags', 'model', 'prefab'].includes(key)) throw new Error(`${label}: неизвестное поле ${key}`);
		}
		checkRef(entry.model);
		return entry;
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

function checkPrefab(ref, prefab, kind) {
	const { ok, errors } = validateModelPrefab(prefab, kind);
	if (!ok) throw new Error(`prefab:${ref}: ${errors.join('; ')}`);
}

async function resolvePrefabLOD(root, ref, prefab, sources = new Map()) {
	const lod = await Promise.all(prefab.lod.map(async level => {
		if (!isRecord(level)) return level;
		if (typeof level.model === 'string') {
			const target = checkRef(level.model);
			if (!sources.has(target)) sources.set(target, readCatalogModel(target, root));
			return { ...level, model: await sources.get(target) };
		}
		if (level.model?.kind === 'gltf') throw new Error(`prefab:${ref}: используйте ссылку id@версия для glTF в lod`);
		return level;
	}));
	return { ...prefab, lod };
}

export async function searchModelCatalog(query, root = defaultRoot) {
	const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
	const matches = [];
	const models = new Map();
	const matchesQuery = ({ kind, format, ref, model, title, description, tags }) => {
		if (terms.length === 0) return true;
		const haystack = [kind, format, ref, model, title, description, ...tags].join(' ').toLowerCase();
		return terms.every(term => haystack.includes(term));
	};
	for (const kind of ['model', 'component']) {
		const directory = join(root, kind + 's');
		for (const file of (await readdir(directory)).sort()) {
			if (!file.endsWith('.json')) continue;
			const ref = file.slice(0, -5);
			const { title, description, tags, gltf } = await readEntry(root, kind, ref);
			const target = kind === 'model' ? ref : `${kind}:${ref}`;
			const format = gltf ? gltf.file.slice(gltf.file.lastIndexOf('.') + 1).toLowerCase() : 'recipe';
			const entry = { ref: target, kind, format, title, description, tags, preview: join(directory, ref + '.png') };
			if (kind === 'model') models.set(ref, entry);
			if (gltf) {
				const { url, scene } = gltfInput(ref, gltf);
				entry.source = { url, scene };
			}
			if (matchesQuery(entry)) matches.push(entry);
		}
	}
	const directory = join(root, 'prefabs');
	const files = await readdir(directory).catch(error => {
		if (error.code === 'ENOENT') return [];
		throw error;
	});
	for (const file of files.sort()) {
		if (!file.endsWith('.json')) continue;
		const ref = file.slice(0, -5);
		const { model, prefab, title, description, tags } = await readEntry(root, 'prefab', ref);
		const source = models.get(model);
		if (!source) throw new Error(`prefab:${ref}: нет записи каталога model:${model}`);
		const { format, preview } = source;
		const resolved = Array.isArray(prefab?.lod) ? await resolvePrefabLOD(root, ref, prefab) : prefab;
		checkPrefab(ref, resolved, format === 'recipe' ? 'recipe' : 'gltf');
		const entry = { ref: `prefab:${ref}`, kind: 'prefab', model, format, title, description, tags, preview };
		if (Array.isArray(resolved.lod)) entry.lodLevels = resolved.lod.length + 1;
		if (matchesQuery(entry)) matches.push(entry);
	}
	return matches;
}

export async function readCatalogPrefab(ref, root = defaultRoot) {
	const { model, prefab: manifest } = await readEntry(root, 'prefab', ref);
	const input = await readCatalogModel(model, root);
	const prefab = Array.isArray(manifest?.lod)
		? await resolvePrefabLOD(root, ref, manifest, new Map([[model, input]]))
		: manifest;
	checkPrefab(ref, prefab, input.kind);
	if (input.kind === 'recipe') {
		const check = validateModelRecipe(input.recipe);
		if (!check.ok) throw new Error(`prefab:${ref}: ${check.errors.join('; ')}`);
	}
	return { ...input, prefab };
}

export async function readCatalogModel(target, root = defaultRoot) {
	if (target.startsWith('prefab:')) return readCatalogPrefab(target.slice('prefab:'.length), root);
	const component = target.startsWith('component:');
	const entry = component ? undefined : await readEntry(root, 'model', target);
	if (entry?.gltf) return gltfInput(target, entry.gltf);
	return { kind: 'recipe', recipe: await expandCatalogRecipe(target, root, entry) };
}

export async function readCatalogRecipe(target, root = defaultRoot) {
	if (target.startsWith('prefab:')) throw new Error(`${target}: используйте export-prefab с id@версией`);
	const input = await readCatalogModel(target, root);
	if (input.kind !== 'recipe') throw new Error(`${target}: export доступен только для JSON-рецептов; путь к файлу glTF указан в search`);
	return input.recipe;
}

export async function createCatalogVariant(source, target, patch, root = defaultRoot) {
	const entry = await readEntry(root, 'model', source);
	if (entry.gltf) throw new Error(`${source}: variant доступен только для JSON-рецептов`);
	checkRef(target);
	if (!isRecord(patch)) throw new Error('Правки варианта должны быть объектом');
	for (const key of Object.keys(patch)) {
		if (!['title', 'description', 'tags', 'dependencies', 'overrides'].includes(key)) {
			throw new Error(`Неизвестное поле правок варианта: ${key}`);
		}
	}
	entry.title = Object.hasOwn(patch, 'title') ? patch.title : target;
	if (Object.hasOwn(patch, 'description')) entry.description = patch.description;
	if (Object.hasOwn(patch, 'tags')) entry.tags = patch.tags;
	checkMetadata(entry, target);
	if (Object.hasOwn(patch, 'dependencies')) {
		if (!isRecord(patch.dependencies)) throw new Error('dependencies должен быть объектом');
		for (const [alias, ref] of Object.entries(patch.dependencies)) {
			if (!Object.hasOwn(entry.dependencies ?? {}, alias)) throw new Error(`Нет псевдонима зависимости ${JSON.stringify(alias)} в ${source}`);
			entry.dependencies[alias] = checkRef(ref);
		}
	}
	if (Object.hasOwn(patch, 'overrides')) {
		if (!isRecord(patch.overrides)) throw new Error('overrides должен быть объектом');
		const previous = entry.recipe.overrides ?? {};
		entry.recipe.overrides = {
			...previous,
			...Object.fromEntries(Object.entries(patch.overrides).map(([path, change]) => {
				if (!isRecord(change)) throw new Error(`overrides[${JSON.stringify(path)}] должен быть объектом`);
				const prior = Object.hasOwn(previous, path) ? previous[path] : undefined;
				const update = { ...prior, ...change };
				if (isRecord(prior?.geometry) && isRecord(change.geometry)) {
					update.geometry = { ...prior.geometry, ...change.geometry };
				}
				return [path, update];
			}))
		};
	}
	entry.recipe.name = target.split('@')[0];

	const directory = join(root, 'models');
	const manifest = join(directory, target + '.json');
	const preview = join(directory, target + '.png');
	for (const path of [manifest, preview]) {
		try { await lstat(path); }
		catch (error) {
			if (error.code === 'ENOENT') continue;
			throw error;
		}
		throw new Error(`${target}: файл варианта уже существует: ${path}`);
	}
	// Разворачивание меняет рецепт: на диск идут исходные псевдонимы и точные ссылки.
	const json = JSON.stringify(entry, null, 2) + '\n';
	const recipe = await expandCatalogRecipe(target, root, entry);
	const check = validateModelRecipe(recipe);
	if (!check.ok) throw new Error(check.errors.join('; '));
	const { renderModelImages } = await import('./model-preview-images.mjs');
	const [[, png]] = await renderModelImages({ kind: 'recipe', recipe }, ['iso']);

	const staging = await mkdtemp(join(directory, '.variant-'));
	try {
		const stagedManifest = join(staging, 'model.json');
		const stagedPreview = join(staging, 'iso.png');
		await writeFile(stagedManifest, json);
		await writeFile(stagedPreview, Buffer.from(png, 'base64'));
		// JSON делает запись видимой для search. Публикуем его последним, без перезаписи.
		await link(stagedPreview, preview);
		try { await link(stagedManifest, manifest); }
		catch (error) {
			await unlink(preview);
			throw error;
		}
	} finally { await rm(staging, { recursive: true, force: true }); }
	return { ref: target, manifest, preview };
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
