import * as T from 'three';
import * as TF from '../../src/threeForge.js';

// Общий объёмный шум для литосферы, облаков и короны. Два отсчёта на октаву.
const noise = `
	uniform sampler2D field;
	uniform float seconds;
	float sample3(vec3 p) {
		vec3 i = floor(p), f = fract(p);
		f = f*f*(3.-2.*f);
		vec2 uv = (i.xy + f.xy + i.z * vec2(37.,17.) + .5)/256.;
		return mix(texture2D(field,uv).r, texture2D(field,uv+vec2(37.,17.)/256.).r, f.z);
	}
	float fbm(vec3 p) {
		float sum = 0., a = .53;
		for (int i=0;i<6;i++) {
			sum += a*sample3(p);
			p = p.yzx*2.08+13.4;
			a *= .48;
		}
		return sum;
	}
`;
const vertexShader = `
	varying vec3 localPos, normalV, eye;
	void main() {
		localPos = position;
		vec4 v = modelViewMatrix * vec4(position,1.);
		normalV = normalMatrix * normal;
		eye = isOrthographic ? vec3(0,0,1) : -v.xyz;
		gl_Position = projectionMatrix * v;
	}
`;
const surface = noise + `
	varying vec3 localPos, normalV, eye;
	uniform vec3 lightDir, sea, land, air;
	uniform float seed, bands;
	void main() {
		vec3 n = normalize(normalV), v = normalize(eye);
		vec3 l = mat3(viewMatrix)*lightDir;
		float day = dot(n,l);
		float facing = max(dot(n,v),0.);
		vec3 p = normalize(localPos);
		vec3 q = p*3.1+seed;
		float height = fbm(q+fbm(q*2.2)*.5);
		float terrain = smoothstep(.49,.53,height);
		float detail = fbm(q*16.);
		vec3 ocean = sea*(.25+smoothstep(.2,.52,height));
		vec3 continents = land*(.25+detail) + vec3(.38,.31,.16)*smoothstep(.26,.65,detail);
		vec3 albedo = mix(ocean, continents, terrain);
		float spec = pow(max(dot(reflect(-l,n),v),0.),56.)*(1.-terrain);
		float latitude = abs(p.y);
		albedo = mix(albedo,vec3(.8,.92,1.),smoothstep(.92,1.05,latitude+.19*detail));
		float storms = fbm(q*1.6+vec3(.013*seconds,.13*height,0.)+detail*.32);
		float cloud = smoothstep(.50,.73,storms+.09*(detail-.5));
		if (bands>0.) {
			float line = p.y+.035*storms+.024*height;
			float f = fbm(vec3(line*52.,seed,p.z));
			albedo = mix(sea,land,smoothstep(.22,.74,f+.12*sin(40.*line)));
			cloud *= .33;
			spec *= .05;
		}
		albedo = mix(albedo,vec3(1.,.98,.97),cloud);
		vec3 lit = albedo*(vec3(.014,.028,.065)+vec3(1.35,1.2,1.07)*max(day,0.));
		lit += (.75*spec+pow(1.-facing,3.)*air*2.2)*smoothstep(-.36,.52,day);
		lit += air*(.024+.11*max(day,0.))*pow(1.-facing,1.9);
		float hubs = smoothstep(.51,.6,detail)*terrain*(1.-smoothstep(.54,.65,height));
		float lamps = smoothstep(.62,.85,sample3(q*145.));
		lit += vec3(2.5,1.2,.35)*hubs*lamps*(1.-smoothstep(-.18,.08,day))*(1.-cloud)*(1.-bands);
		gl_FragColor = vec4(lit,1.);
		#include <tonemapping_fragment>
		#include <colorspace_fragment>
	}
`;

function starMaterial(shared, halo) {
	return new T.ShaderMaterial({
		uniforms: shared, vertexShader, transparent: halo, depthWrite: !halo, blending: halo ? T.AdditiveBlending : T.NormalBlending,
		fragmentShader: noise + `varying vec3 localPos, normalV, eye;
		void main() {` + (halo ? `
			vec2 xy = localPos.xy;
			float r = length(xy);
			vec3 p = vec3(xy/max(.001,r),seconds*.06);
			float ray = fbm(p*7.+r);
			float corona = exp(-max(r-.97,0.)*4.8)*(1.+2.7*ray);
			float flare = exp(-abs(xy.y)*55.) * exp(-abs(xy.x)*.84);
			float tail = max(0.,1.-r*.2);
			vec3 col = vec3(1.,.37,.095)*(corona + tail*tail*(1.9*flare+.42*ray*ray));
			gl_FragColor = vec4(col,tail);
		` : `
			vec3 p = normalize(localPos);
			float t = fbm(5.*p+vec3(.08*seconds,0.,fbm(p*13.)));
			float granular = fbm(37.*p+.05*seconds);
			float rim = 1.-max(0.,dot(normalize(normalV),normalize(eye)));
			vec3 col = mix(vec3(2.1,.24,.02),vec3(9.,6.1,2.1),smoothstep(.32,.83,t+.25*granular));
			gl_FragColor = vec4(col+vec3(2.,.65,.16)*rim,1.);
		`) + `
			#include <tonemapping_fragment>
			#include <colorspace_fragment>
		}`
	});
}

function rings() {
	const geometry = new T.RingGeometry(1.29,2.25,144,1);
	const material = new T.ShaderMaterial({
		transparent:true, side:T.DoubleSide, depthWrite:false, vertexShader,
		fragmentShader: `varying vec3 localPos;
			void main() {
				float r = length(localPos.xy);
				float opacity = .43+.18*sin(89.*r)+.13*sin(183.*r)+.09*sin(41.*r);
				opacity *= smoothstep(.016,.038,abs(r-1.91)) * smoothstep(0.,.09,2.25-r);
				gl_FragColor = vec4(mix(vec3(.26,.15,.13),vec3(.97,.82,.59),opacity),opacity);
				#include <tonemapping_fragment>
				#include <colorspace_fragment>
			}`
	});
	const ring = new T.Mesh(geometry,material);
	ring.rotation.set(-1.27,.3,-.4);
	return ring;
}

function orbit(center,radius) {
	const points = Array.from({length:256},(_,i) => {
		const a = i * Math.PI / 128;
		return new T.Vector3(radius*Math.cos(a),0,radius*Math.sin(a));
	});
	const line = new T.LineLoop(new T.BufferGeometry().setFromPoints(points),
		new T.LineBasicMaterial({color:0x72e1ff,transparent:true,opacity:.18,depthWrite:false}));
	line.position.copy(center);
	return line;
}

export function createEnvironment(scene) {
	const root = new T.Group(), orbits = new T.Group();
	const sky = TF.createStarfield({count:35000,size:1.12,nebula:1.15});
	sky.rotation.x = -.52;
	scene.add(root,sky,orbits);
	const random = TF.createPRNG(397);
	const field = new T.DataTexture(Uint8Array.from({length:256*256},()=>random()*256),256,256,T.RedFormat);
	field.magFilter = field.minFilter = T.LinearFilter;
	field.wrapS = field.wrapT = T.RepeatWrapping;
	field.needsUpdate = true;
	const shared = {field:{value:field},seconds:{value:0}};
	const sphere = new T.SphereGeometry(1,96,64);
	const star = new T.Mesh(sphere,starMaterial(shared,false));
	star.position.set(-91,0,-64);
	star.scale.setScalar(12);
	const halo = new T.Mesh(new T.PlaneGeometry(10,10),starMaterial(shared,true));
	star.add(halo);
	root.add(star);
	const planets = [], moons = [];
	const configs = [
		['Нерея',53,-54,22,0x12619a,0x346458,0x51b9ff,0],
		['Эол',-68,23,9,0x6a3642,0xf5c380,0xffac63,1],
		['Иней',-208,-128,16,0x4275a3,0x99ccdd,0x99eaff,0],
		['Гелиада',172,168,28,0x822e26,0xdb713b,0xff8653,0],
		['Кобальт',-342,243,37,0x233359,0x8065bd,0x868fff,1]
	];
	for (const [name,x,z,r,sea,land,air,bands] of configs) {
		const light = star.position.clone().sub(new T.Vector3(x,0,z)).normalize();
		const material = new T.ShaderMaterial({ vertexShader, fragmentShader:surface,
			uniforms:{...shared,lightDir:{value:light},sea:{value:new T.Color(sea)},land:{value:new T.Color(land)},
				air:{value:new T.Color(air)},bands:{value:bands},seed:{value:planets.length*3.1+4}} });
		const planet = new T.Mesh(sphere,material);
		planet.position.set(x,0,z);
		planet.name = name;
		planet.scale.setScalar(r);
		planet.rotation.z = .26;
		root.add(planet);
		planets.push(planet);
		const atmosphere = new T.Mesh(sphere,TF.createAtmosphereMaterial({color:air,lightDirection:light,intensity:2.1}));
		atmosphere.scale.setScalar(1.046);
		planet.add(atmosphere);
		if (bands) planet.add(rings());
		orbits.add(orbit(star.position,star.position.distanceTo(planet.position)));
		const moon = new T.Mesh(TF.createRockGeometry({radius:1,detail:4,color:0xb8becb,seed:moons.length+8}),
			new T.MeshStandardMaterial({vertexColors:true,roughness:.99}));
		moon.scale.setScalar(.136*r);
		moon.userData.distance = r*(bands ? 2.8 : 1.65);
		root.add(moon);
		moons.push(moon);
		orbits.add(orbit(planet.position,moon.userData.distance));
	}
	return {
		root, star, planets, moons, orbits, sky,
		update(time,camera) {
			shared.seconds.value = time;
			halo.quaternion.copy(camera.quaternion);
			planets.forEach((planet,i) => {
				planet.rotation.y = .024*time/(1+.3*i);
				const moon = moons[i], a = .067*time+2.64+2*i;
				moon.position.set(Math.cos(a),0,Math.sin(a)).multiplyScalar(moon.userData.distance).add(planet.position);
				moon.rotation.y = time*.15;
			});
		},
		dispose() {
			const resources = new Set([field]);
			sky.dispose();
			for (const group of [root,orbits]) {
				group.removeFromParent();
				group.traverse(obj => { if (obj.geometry) resources.add(obj.geometry).add(obj.material); });
			}
			for (const resource of resources) resource.dispose();
		}
	};
}
