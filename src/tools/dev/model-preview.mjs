import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { validateModelRecipe } from '../../threeForge.js';
import { readModelInput } from './model-input.mjs';
import { withModelPage } from './model-browser.mjs';

const usage = 'npm run model:preview -- (recipe.json | --preset rover | --catalog id@версия) --out directory';
try {
	const args = process.argv.slice(2);
	const outArg = args.at(-1);
	if (args.at(-2) !== '--out' || !outArg || outArg.startsWith('--')) throw new Error('Использование: ' + usage);
	const input = await readModelInput(args.slice(0, -2), usage);
	if (input.kind === 'recipe') {
		const check = validateModelRecipe(input.recipe);
		if (!check.ok) throw new Error(check.errors.join('; '));
	}
	const out = resolve(outArg);
	const files = await withModelPage(input, page => page.evaluate(async data => {
		const { createModelPreview } = await import('/src/tools/dev/model-preview-render.js');
		let model, dispose;
		if (data.kind === 'gltf') {
			const { openGLTFModel } = await import('/src/tools/dev/model-scene.js');
			({ scene: model, dispose } = await openGLTFModel(data));
		} else {
			const { createModel } = await import('/src/threeForge.js');
			model = createModel(data.recipe);
			dispose = () => model.dispose();
		}
		const preview = createModelPreview(model, dispose);
		try {
			return preview.views.map(view => {
				const png = preview.draw(view);
				if (!png.startsWith('data:image/png;base64,')) throw new Error(`Не удалось получить PNG (${view})`);
				return [view, png.slice('data:image/png;base64,'.length)];
			});
		}
		finally { preview.dispose(); }
	}, input), { webgl: true });
	await mkdir(out, { recursive: true });
	const images = {};
	for (const [view, png] of files) {
		images[view] = join(out, view + '.png');
		await writeFile(images[view], Buffer.from(png, 'base64'));
	}
	console.log(JSON.stringify({ ok: true, images }, null, 2));
} catch (error) {
	console.error(JSON.stringify({ ok: false, errors: [error.message] }, null, 2));
	process.exitCode = 1;
}
