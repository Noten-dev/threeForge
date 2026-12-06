import { validateModelRecipe } from '../../threeForge.js';
import { readCatalogRecipe, searchModelCatalog } from './model-catalog-data.mjs';

try {
	const [command, ...args] = process.argv.slice(2);
	if (command === 'search') {
		console.log(JSON.stringify({ ok: true, entries: await searchModelCatalog(args.join(' ')) }, null, 2));
	} else if (command === 'export' && args.length === 1) {
		const recipe = await readCatalogRecipe(args[0]);
		const check = validateModelRecipe(recipe);
		if (!check.ok) throw new Error(check.errors.join('; '));
		console.log(JSON.stringify(recipe, null, 2));
	} else throw new Error('Использование: npm run model:catalog -- search [запрос] | export <id@версия | component:id@версия>');
} catch (error) {
	console.error(JSON.stringify({ ok: false, errors: [error.message] }, null, 2));
	process.exitCode = 1;
}
