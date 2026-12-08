import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';
// 可传入优化前的源码文件，确保前后使用相同数据、预热及采样规则。
const file = process.argv[2] ?? 'src/utils/bezier-bool.ts';
const source = readFileSync(file, 'utf8');
const js = ts.transpileModule(source, { compilerOptions: {target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext} }).outputText;
const lib = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
function circle(x,y,r) {
  const k=r*.5522847498307936;
  return [[
    {point:{x:x+r,y},handleIn:{x:0,y:-k},handleOut:{x:0,y:k}},
    {point:{x,y:y+r},handleIn:{x:k,y:0},handleOut:{x:-k,y:0}},
    {point:{x:x-r,y},handleIn:{x:0,y:k},handleOut:{x:0,y:-k}},
    {point:{x,y:y-r},handleIn:{x:-k,y:0},handleOut:{x:k,y:0}},
  ]];
}
const chain=Array.from({length:6},(_,i)=>circle(Math.cos(i*2.4)*100,Math.sin(i*2.4)*100,100));
const sparseA=Array.from({length:8},(_,i)=>circle(i*50,0,15)).flat();
const sparseB=Array.from({length:8},(_,i)=>circle(i*50,12,15)).flat();
const cases=[
  ['双圆并集',()=>lib.union(circle(0,0,100),circle(100,0,100))],
  ['6 组顺序并集',()=>lib.booleanBezierMany(chain,'UNION')],
  ['16 轮廓稀疏并集',()=>lib.union(sparseA,sparseB)],
];
const report={source:file,cases:[]};
for(const [name,run] of cases) {
  for(let i=0;i<2;i++)run();
  const samples=[];
  let result;
  for(let i=0;i<7;i++){const start=performance.now();result=run();samples.push(performance.now()-start);}
  samples.sort((a,b)=>a-b);
  report.cases.push({name,medianMs:+samples[3].toFixed(3),p95Ms:+samples[6].toFixed(3),loops:result.length,anchors:result.flat().length});
  console.error(name+' 完成');
}
console.log(JSON.stringify(report,null,2));
