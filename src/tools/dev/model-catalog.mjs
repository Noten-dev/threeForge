import { readFile } from 'node:fs/promises';
import { validateModelRecipe } from '../../threeForge.js';
import { createCatalogVariant, readCatalogRecipe, searchModelCatalog } from './model-catalog-data.mjs';

try {
	const [command, ...args] = process.argv.slice(2);
	if (command === 'search') {
		console.log(JSON.stringify({ ok: true, entries: await searchModelCatalog(args.join(' ')) }, null, 2));
	} else if (command === 'export' && args.length === 1) {
		const recipe = await readCatalogRecipe(args[0]);
		const check = validateModelRecipe(recipe);
		if (!check.ok) throw new Error(check.errors.join('; '));
		console.log(JSON.stringify(recipe, null, 2));
	} else if (command === 'variant' && args.length === 3) {
		const [source, target, file] = args;
		const variant = await createCatalogVariant(source, target, JSON.parse(await readFile(file, 'utf8')));
		console.log(JSON.stringify({ ok: true, ...variant }, null, 2));
	} else throw new Error('Использование: npm run model:catalog -- search [запрос] | export <id@версия | component:id@версия> | variant <исходник@версия> <вариант@версия> <правки.json>');
} catch (error) {
	console.error(JSON.stringify({ ok: false, errors: [error.message] }, null, 2));
	process.exitCode = 1;
}
