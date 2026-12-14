import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';

// Versioned upstream artifacts only. --sync reproduces the committed files.
// The default integrity check makes no network requests.
const sources=[
  ['xlsx.full.min.js','https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js',951904,'cc015130aa8521e7f088f88898eba949ccdcbfb38df0bd129b44b7273c3a6f41'],
  ['xlsx.LICENSE.txt','https://cdn.sheetjs.com/xlsx-0.20.3/package/LICENSE',11355,'4d2a38ac35cda06a555c84074a819d413339cd3691b822cae50f8f322fe01f64'],
  ['pretendard-variable-1.3.9.woff2','https://cdn.jsdelivr.net/npm/pretendard@1.3.9/dist/web/variable/woff2/PretendardVariable.woff2',2057688,'9599f12fd42fc0bce1cd50b47a0c022e108d7aa64dd0d1bb0ed44f3282d900b4'],
  ['pretendard.LICENSE.txt','https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/LICENSE',4418,'d31ddd9f2bed32fd7e302a205cf2380ba0de6529152d239ef99cfb6f261bfc04']
];
const mode=process.argv[2]||'--check';
if(!['--check','--sync'].includes(mode))throw new Error('Use --check or --sync');
const assets=await Promise.all(sources.map(async([name,url,length,digest])=>{
  const file=new URL('../public/assets/vendor/'+name,import.meta.url);
  let bytes;
  if(mode==='--sync'){
    const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000)});
    if(!response.ok)throw new Error('Upstream file unavailable: '+name);
    bytes=Buffer.from(await response.arrayBuffer());
  }else bytes=await readFile(file);
  if(bytes.length!==length||createHash('sha256').update(bytes).digest('hex')!==digest)throw new Error('Unexpected bytes for '+name);
  return {file,bytes};
}));
if(mode==='--sync')await Promise.all(assets.map(({file,bytes})=>writeFile(file,bytes)));
console.log('Verified '+assets.length+' pinned browser assets.');
