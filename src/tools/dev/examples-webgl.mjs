/** Дополнительные примеры вне прикладных сценариев CI. Проверяем настоящий вывод WebGL. */
import assert from 'node:assert/strict';
import {inBrowser} from './space-browser.mjs';

await inBrowser({width:800,height:450},async({page,url})=>{
	for (const name of ['atmosphere-studio','cloud-gardens','megastructure','sword-field','winter-walk']) {
		await page.goto(url+'/examples/'+name+'.html',{timeout:90000});
		await page.waitForFunction(()=>[...document.querySelectorAll('canvas')].some(c=>c.width>=400 && c.getContext('webgl2')),
			null,{timeout:60000});
		const state = await page.evaluate(async()=>{
			const canvas = [...document.querySelectorAll('canvas')].find(c=>c.width>=400 && c.getContext('webgl2'));
			const gl = canvas.getContext('webgl2');
			const sample = document.createElement('canvas');
			sample.width = 64; sample.height = 36;
			const ctx = sample.getContext('2d',{willReadFrequently:true});
			let colors = 0;
			for (let i=0;i<24;i++) {
				await new Promise(requestAnimationFrame);
				ctx.drawImage(canvas,0,0,64,36);
				const bytes = ctx.getImageData(0,0,64,36).data;
				colors = Math.max(colors,new Set(new Uint32Array(bytes.buffer)).size);
				if (i>=3 && colors>32) break;
			}
			return {colors,gl:gl.getError(),lost:gl.isContextLost()};
		});
		console.log(name,state);
		assert.equal(state.gl,0);
		assert.equal(state.lost,false);
		assert.ok(state.colors>32,name+' не отрисовал сцену');
	}
});
