import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

function run(tool, ...args) {
	return spawnSync(process.execPath, [fileURLToPath(new URL(`./${tool}.mjs`, import.meta.url)), ...args], { encoding: 'utf8' });
}

function inspect(...args) {
	const result = run('model-recipe', ...args);
	assert.equal(result.status, 0, result.stderr);
	return JSON.parse(result.stdout);
}

function recipeFile(t, recipe) {
	const dir = mkdtempSync(join(tmpdir(), 'threeforge-recipe-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, 'recipe.json');
	writeFileSync(file, JSON.stringify(recipe));
	return { file, dir };
}

test('inspect: дерево ровера различает копии, но сохраняет пути исходных деталей', () => {
	const { tree, meshes, triangles } = inspect('--preset', 'rover');
	const axles = tree.children.filter(node => node.recipePath === 'axle');
	assert.deepEqual(axles.map(node => node.name), ['axle', 'axle_1', 'axle_2']);
	for (const axle of axles) {
		const wheels = axle.children.filter(node => node.recipePath === 'axle/wheel');
		assert.deepEqual(wheels.map(node => node.name), ['wheel', 'wheel_mirror']);
		for (const wheel of wheels) assert.ok(wheel.children.some(node => node.kind === 'mesh' && node.recipePath === 'axle/wheel/tire'));
	}
	const flatten = node => [node, ...(node.children ?? []).flatMap(flatten)];
	const leaves = flatten(tree).filter(node => node.kind === 'mesh');
	assert.equal(leaves.length, meshes);
	assert.equal(leaves.reduce((sum, node) => sum + node.triangles, 0), triangles);
});

test('inspect --unmerged восстанавливает адресуемые детали, не придумывая путь через узел без ID', t => {
	const { file } = recipeFile(t, { merge: true, material: 'paint', materials: { paint: {} }, parts: [
		{ id: 'group', parts: [{ id: 'first' }, { id: 'second', position: [1, 0, 0] }] },
		{ parts: [{ id: 'third', position: [2, 0, 0] }] }
	] });
	const merged = inspect(file), unmerged = inspect('--unmerged', file);
	assert.equal(merged.meshes, 1);
	assert.equal(unmerged.meshes, 3);
	assert.equal(merged.triangles, unmerged.triangles);
	assert.deepEqual(merged.bounds, unmerged.bounds);
	assert.deepEqual(unmerged.tree.children[0].children.map(node => node.recipePath), ['group/first', 'group/second']);
	const third = unmerged.tree.children[1].children[0];
	assert.equal(third.id, 'third');
	assert.equal(third.recipePath, undefined);
});

test('невалидный JSON-рецепт отклоняется обеими командами, предпросмотр не создаёт выходных файлов', t => {
	const { dir, file } = recipeFile(t, { merge: 'yes', parts: [{ type: 'tube' }] });
	for (const [tool, args] of [['model-recipe', ['--unmerged', file]], ['model-preview', [file, '--out', join(dir, 'preview')]]]) {
		const result = run(tool, ...args);
		assert.equal(result.status, 1);
		assert.equal(result.stdout, '');
		assert.match(JSON.parse(result.stderr).errors.join('; '), /merge.*geometry\.points/);
	}
	assert.deepEqual(readdirSync(dir), ['recipe.json']);
});
