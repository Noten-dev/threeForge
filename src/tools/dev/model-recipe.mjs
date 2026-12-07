/** CLI для инспекции JSON-рецептов и готовых моделей каталога. */
import { readModelInput } from './model-input.mjs';
import { inspectModelInput } from './model-scene.js';

try {
	const args = process.argv.slice(2);
	const unmerged = args[0] === '--unmerged';
	const input = await readModelInput(unmerged ? args.slice(1) : args,
		'npm run model:inspect -- [--unmerged] (recipe.json | --preset rover | --catalog id@версия | --catalog prefab:id@версия)');
	if (unmerged && input.kind === 'gltf') throw new Error('--unmerged применим только к JSON-рецептам');
	const imports = input.kind === 'gltf' ? [input] : [];
	for (const { model } of input.prefab?.lod ?? []) if (model.kind === 'gltf') imports.push(model);
	let report;
	if (imports.length) {
		const { withModelPage } = await import('./model-browser.mjs');
		report = await withModelPage(imports[0], page => page.evaluate(async ({ input, unmerged }) => {
			const { inspectModelInput } = await import('/src/tools/dev/model-scene.js');
			return inspectModelInput(input, unmerged);
		}, { input, unmerged }), { imports });
	} else report = await inspectModelInput(input, unmerged);
	console.log(JSON.stringify(report, null, 2));
} catch (error) {
	console.error(JSON.stringify({ ok: false, errors: [error.message] }, null, 2));
	process.exitCode = 1;
}
