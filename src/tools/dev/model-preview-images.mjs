import { withModelPage } from './model-browser.mjs';

export async function renderModelImages(input, views) {
	return withModelPage(input, page => page.evaluate(async ({ data, views }) => {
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
			const prefix = 'data:image/png;base64,';
			return (views ?? preview.views).map(view => {
				const png = preview.draw(view);
				if (!png.startsWith(prefix)) throw new Error(`Не удалось получить PNG (${view})`);
				return [view, png.slice(prefix.length)];
			});
		} finally { preview.dispose(); }
	}, { data: input, views }), { webgl: true });
}
