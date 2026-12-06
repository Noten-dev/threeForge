import { readFile } from 'node:fs/promises';
import { getModelPreset } from '../../threeForge.js';
import { readCatalogModel } from './model-catalog-data.mjs';

export async function readModelInput(args, usage) {
	if (args.length === 2 && args[0] === '--preset' && args[1] && !args[1].startsWith('--')) {
		return { kind: 'recipe', recipe: getModelPreset(args[1]) };
	}
	if (args.length === 2 && args[0] === '--catalog' && args[1] && !args[1].startsWith('--')) {
		return readCatalogModel(args[1]);
	}
	if (args.length === 1 && args[0] && !args[0].startsWith('--')) {
		return { kind: 'recipe', recipe: JSON.parse(await readFile(args[0], 'utf8')) };
	}
	throw new Error('Использование: ' + usage);
}
