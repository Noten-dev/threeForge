import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { validateModelRecipe } from '../../threeForge.js';
import { readModelInput } from './model-input.mjs';
import { renderModelImages } from './model-preview-images.mjs';

const usage = 'npm run model:preview -- (recipe.json | --preset rover | --catalog id@версия | --catalog prefab:id@версия) --out directory';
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
	const files = await renderModelImages(input);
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
