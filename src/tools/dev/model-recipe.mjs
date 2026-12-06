/** CLI для JSON-рецептов: валидация и оценка собранной модели без DOM/WebGL. */
import * as THREE from 'three';
import { createModel } from '../../threeForge.js';
import { readModelInput } from './model-input.mjs';

let model;
try {
	const args = process.argv.slice(2);
	const unmerged = args[0] === '--unmerged';
	const recipe = await readModelInput(unmerged ? args.slice(1) : args,
		'npm run model:inspect -- [--unmerged] (recipe.json | --preset rover | --catalog rover@1)');
	model = createModel(unmerged && recipe?.merge === true ? { ...recipe, merge: false } : recipe);
	const geometries = new Set(), materials = new Set(), names = new Set(), duplicates = new Set();
	if (model.name) names.add(model.name);
	let meshes = 0, triangles = 0;
	const describe = (node, parentPath) => {
		if (node.name) { if (names.has(node.name)) duplicates.add(node.name); names.add(node.name); }
		const entry = { name: node.name, kind: node.isMesh ? 'mesh' : 'group' };
		const id = node.userData.modelPartId;
		let recipePath = null;
		if (id !== undefined) {
			entry.id = id;
			if (parentPath !== null) entry.recipePath = recipePath = parentPath ? parentPath + '/' + id : id;
		}
		if (node.isMesh) {
			meshes++;
			geometries.add(node.geometry);
			materials.add(node.material);
			entry.triangles = (node.geometry.index?.count ?? node.geometry.attributes.position.count) / 3;
			triangles += entry.triangles;
		}
		if (node.children.length) entry.children = node.children.map(child => describe(child, recipePath));
		return entry;
	};
	const tree = { name: model.name, kind: 'model', children: model.children.map(node => describe(node, '')) };
	const bounds = new THREE.Box3().setFromObject(model, true);
	console.log(JSON.stringify({ ok: true, meshes, triangles, geometries: geometries.size, materials: materials.size,
		bounds: { min: bounds.min.toArray(), max: bounds.max.toArray(), size: bounds.getSize(new THREE.Vector3()).toArray() },
		tree,
		names: [...names], duplicateNames: [...duplicates],
		note: 'Треугольники учитывают все копии. recipePath адресует исходную деталь, а не отдельную копию. При merge детали могут исчезать из дерева; используйте --unmerged.' }, null, 2));
} catch (error) {
	console.error(JSON.stringify({ ok: false, errors: [error.message] }, null, 2));
	process.exitCode = 1;
} finally { model?.dispose(); }
