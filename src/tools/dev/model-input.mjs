import { readFile } from 'node:fs/promises';
import { getModelPreset } from '../../threeForge.js';
import { readCatalogRecipe } from './model-catalog-data.mjs';

export async function readModelInput(args, usage) {
	if (args.length === 2 && args[0] === '--preset' && args[1] && !args[1].startsWith('--')) {
		return getModelPreset(args[1]);
	}
	if (args.length === 2 && args[0] === '--catalog' && args[1] && !args[1].startsWith('--')) {
		return readCatalogRecipe(args[1]);
	}
	if (args.length === 1 && args[0] && !args[0].startsWith('--')) {
		return JSON.parse(await readFile(args[0], 'utf8'));
	}
	throw new Error('Использование: ' + usage);
}
