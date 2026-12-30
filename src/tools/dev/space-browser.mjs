import {chromium} from 'playwright-core';
import {createDevServer} from './serve.mjs';

export async function inBrowser(viewport,run,{gpu=false}={}) {
	const server = createDevServer();
	await new Promise((resolve,reject)=>{
		server.once('error',reject);
		server.listen(0,'127.0.0.1',resolve);
	});
	let browser;
	try {
		const args = gpu ? ['--enable-gpu','--disable-software-rasterizer'] :
			['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader'];
		const executablePath = process.env.TF_CHROME || undefined;
		browser = await chromium.launch({args,executablePath,channel:gpu && !executablePath ? 'chromium' : undefined});
		const page = await browser.newPage({viewport});
		const errors = [];
		page.on('pageerror',e=>errors.push(e.stack));
		page.on('console',m=>{ if (m.type()==='error') errors.push(m.text()); });
		const url = 'http://127.0.0.1:'+server.address().port;
		try {
			const result = await run({page,url,browser,version:browser.version()});
			if (errors.length) throw new Error('Ошибки браузера');
			return result;
		} finally {
			for (const e of errors) console.error(e);
		}
	} finally {
		await browser?.close();
		server.close();
	}
}

export async function openSpace(page,url,query='manual') {
	await page.goto(url+'/examples/space-benchmark.html?'+query);
	await page.waitForFunction(()=>window.__space,null,{timeout:60000});
}
