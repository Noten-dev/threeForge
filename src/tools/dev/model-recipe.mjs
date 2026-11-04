/** CLI для JSON-рецептов: валидация и оценка собранной модели без DOM/WebGL. */
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { createModel, getModelPreset, validateModelRecipe } from '../../threeforge-v2_6_0.js';

let model;
try {
	const args = process.argv.slice(2);
	if (!((args.length === 1 && !args[0].startsWith('--')) || (args.length === 2 && args[0] === '--preset'))) {
		throw new Error('Использование: npm run model:inspect -- recipe.json | --preset rover');
	}
	const recipe = args[0] === '--preset' ? getModelPreset(args[1]) : JSON.parse(await readFile(args[0], 'utf8'));
	const check = validateModelRecipe(recipe);
	if (!check.ok) throw new Error(check.errors.join('\n'));
	model = createModel(recipe);
	const geometries = new Set(), materials = new Set(), names = new Set(), duplicates = new Set();
	let meshes = 0, triangles = 0;
	model.traverse(node => {
		if (node.name) { if (names.has(node.name)) duplicates.add(node.name); names.add(node.name); }
		if (!node.isMesh) return;
		meshes++;
		geometries.add(node.geometry);
		for (const mat of Array.isArray(node.material) ? node.material : [node.material]) materials.add(mat);
		triangles += (node.geometry.index?.count ?? node.geometry.attributes.position.count) / 3;
	});
	const bounds = new THREE.Box3().setFromObject(model, true);
	console.log(JSON.stringify({ ok: true, meshes, triangles, geometries: geometries.size, materials: materials.size,
		bounds: { min: bounds.min.toArray(), max: bounds.max.toArray(), size: bounds.getSize(new THREE.Vector3()).toArray() },
		names: [...names], duplicateNames: [...duplicates],
		note: 'Треугольники учитывают все копии. Это оценка геометрии, не FPS; повторяющиеся имена ищите внутри нужной подгруппы.' }, null, 2));
} catch (error) {
	console.error(JSON.stringify({ ok: false, errors: [error.message] }, null, 2));
	process.exitCode = 1;
} finally { model?.dispose(); }
