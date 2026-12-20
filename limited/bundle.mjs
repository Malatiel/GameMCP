import {rolldown} from 'rolldown';
const poe=process.argv.includes('--poe');
const b=await rolldown({
  input:poe?'dist/poe.js':process.argv.includes('--components')?'components.mjs':'dist/limited.js', platform:'node',
  treeshake:{moduleSideEffects:false},
  external: ['sharp'],
  plugins:[{name:'native-path',resolveId(id){
    if(id==='../../index.js')return {id:'desktop-touch-local-addon',external:true};
  }}],
  onLog(level, log, handler) {
    if (log.code==='UNRESOLVED_IMPORT') throw new Error(log.message);
    handler(level,log);
  },
});
try {
 const built=await b.write({
   format:'esm',file:poe?'../../poe-out/dist/engine/limited.mjs':process.argv.includes('--components')?'../components.mjs':'../../out/dist/engine/limited.mjs',codeSplitting:false,
   paths:{'desktop-touch-local-addon':'../index.js'},
   banner:'import { createRequire as createCjsRequire } from "node:module"; const require = createCjsRequire(import.meta.url);',
 });
 const used=Object.keys(built.output[0].modules);
 const unsafe=used.filter(f=>f.includes('/dist/tools/')||f.includes('/dist/server-windows.js')||f.includes('/dist/engine/key-locker')||f.endsWith('/dist/engine/cdp-bridge.js')||f.endsWith('/dist/engine/screenshot-cache.js'));
 if(unsafe.length) throw Error('Forbidden import: '+unsafe.join(', '));
 console.log('Bundled modules',used.length,'External',built.output[0].imports);
}finally{await b.close()}
