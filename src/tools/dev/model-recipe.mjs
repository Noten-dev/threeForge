/** CLI для инспекции JSON-рецептов и готовых моделей каталога. */
import { createModel } from '../../threeForge.js';
import { readModelInput } from './model-input.mjs';
import { describeModel } from './model-scene.js';

try {
	const args = process.argv.slice(2);
	const unmerged = args[0] === '--unmerged';
	const input = await readModelInput(unmerged ? args.slice(1) : args,
		'npm run model:inspect -- [--unmerged] (recipe.json | --preset rover | --catalog id@версия | --catalog prefab:id@версия)');
	let report;
	if (input.kind === 'gltf') {
		if (unmerged) throw new Error('--unmerged применим только к JSON-рецептам');
		const { withModelPage } = await import('./model-browser.mjs');
		report = await withModelPage(input, page => page.evaluate(async data => {
			const { openGLTFModel, describeModel } = await import('/src/tools/dev/model-scene.js');
			const instance = await openGLTFModel(data);
			try {
				if (data.prefab?.animations) instance.createAnimator(data.prefab.animations);
				return describeModel(instance.scene, instance.animations);
			} finally { instance.dispose(); }
		}, input));
	} else {
		const { recipe } = input;
		const model = createModel(unmerged && recipe?.merge === true ? { ...recipe, merge: false } : recipe);
		try { report = describeModel(model); }
		finally { model.dispose(); }
	}
	if (input.prefab) report.prefab = input.prefab;
	console.log(JSON.stringify(report, null, 2));
} catch (error) {
	console.error(JSON.stringify({ ok: false, errors: [error.message] }, null, 2));
	process.exitCode = 1;
}
