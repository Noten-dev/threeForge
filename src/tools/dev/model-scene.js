import { Box3, Vector3 } from 'three';
import { createGLTFCache, createModel } from '../../threeForge.js';

export async function openGLTFModel({ url, scene }) {
	const asset = await createGLTFCache().load(url);
	try { return asset.instantiate(scene); }
	finally { asset.dispose(); }
}

export async function inspectModelInput(input, unmerged) {
	async function describe(source, states) {
		if (source.kind === 'gltf') {
			const instance = await openGLTFModel(source);
			try {
				if (states) instance.createAnimator(states);
				return describeModel(instance.scene, instance.animations);
			} finally { instance.dispose(); }
		}
		const { recipe } = source;
		const model = createModel(unmerged && recipe?.merge === true ? { ...recipe, merge: false } : recipe);
		try { return describeModel(model); }
		finally { model.dispose(); }
	}
	const report = await describe(input, input.prefab?.animations);
	if (input.prefab) report.prefab = input.prefab;
	if (input.prefab?.lod) {
		report.lod = [];
		for (const { distance, hysteresis = 0, model } of input.prefab.lod) {
			report.lod.push({ distance, hysteresis, ...await describe(model) });
		}
	}
	return report;
}

export function modelBounds(model) {
	model.updateMatrixWorld(true);
	return new Box3().setFromObject(model, true);
}

export function describeModel(model, animations) {
	const imported = animations !== undefined;
	const geometries = new Set(), materials = new Set(), names = new Set(), duplicates = new Set();
	if (model.name) names.add(model.name);
	let meshes = 0, triangles = 0;
	const describe = (node, parentPath) => {
		if (node.name) { if (names.has(node.name)) duplicates.add(node.name); names.add(node.name); }
		const entry = { name: node.name, kind: node.isMesh ? 'mesh' : 'group' };
		let recipePath = null;
		const id = imported ? undefined : node.userData.modelPartId;
		if (id !== undefined) {
			entry.id = id;
			if (parentPath !== null) entry.recipePath = recipePath = parentPath ? parentPath + '/' + id : id;
		}
		if (node.isMesh) {
			meshes++;
			entry.triangles = Math.floor((node.geometry.index?.count ?? node.geometry.attributes.position.count) / 3)
				* (node.isInstancedMesh ? node.count : 1);
			triangles += entry.triangles;
		}
		if (node.geometry) geometries.add(node.geometry);
		if (Array.isArray(node.material)) for (const material of node.material) materials.add(material);
		else if (node.material) materials.add(node.material);
		if (node.children.length) entry.children = node.children.map(child => describe(child, recipePath));
		return entry;
	};
	const tree = { name: model.name, kind: 'model', children: model.children.map(node => describe(node, '')) };
	const bounds = modelBounds(model);
	const report = { ok: true, meshes, triangles, geometries: geometries.size, materials: materials.size,
		bounds: { min: bounds.min.toArray(), max: bounds.max.toArray(), size: bounds.getSize(new Vector3()).toArray() },
		tree, names: [...names], duplicateNames: [...duplicates] };
	if (imported) report.animations = animations.map(({ name, duration }) => ({ name, duration }));
	else report.note = 'Треугольники учитывают все копии. recipePath адресует исходную деталь, а не отдельную копию. При merge детали могут исчезать из дерева; используйте --unmerged.';
	return report;
}
