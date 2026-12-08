import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const source = readFileSync(new URL('../src/utils/bezier-bool.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const coreUrl = `data:text/javascript;base64,${Buffer.from(js).toString('base64')}`;
const lib = await import(coreUrl);
const engineSource=readFileSync(new URL('../src/demo/engine.ts',import.meta.url),'utf8');
const engineJs=ts.transpileModule(engineSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
  .replace(/(['"])\.\.\/utils\/bezier-bool\1/g,JSON.stringify(coreUrl));
const {SequenceEngine}=await import(`data:text/javascript;base64,${Buffer.from(engineJs).toString('base64')}`);
const zero = () => ({ x: 0, y: 0 });
const polygon = points => [points.map(([x,y]) => ({ point:{x,y},handleIn:zero(),handleOut:zero() }))];
const rect = (x,y,w,h) => polygon([[x,y],[x+w,y],[x+w,y+h],[x,y+h]]);
const circle = (x,y,r) => {
  const k=r*0.5522847498307936;
  return [[
    {point:{x:x+r,y},handleIn:{x:0,y:-k},handleOut:{x:0,y:k}},
    {point:{x,y:y+r},handleIn:{x:k,y:0},handleOut:{x:-k,y:0}},
    {point:{x:x-r,y},handleIn:{x:0,y:k},handleOut:{x:0,y:-k}},
    {point:{x,y:y-r},handleIn:{x:-k,y:0},handleOut:{x:k,y:0}},
  ]];
};
// 精确积分 x dy-y dx，使用 4 点 Gauss 对五次多项式求积。
const area = shape => Math.abs(shape.reduce((sum,ring) => sum+ring.reduce((s,n,i) => {
  const b=ring[(i+1)%ring.length],c=[n.point,{x:n.point.x+n.handleOut.x,y:n.point.y+n.handleOut.y},
    {x:b.point.x+b.handleIn.x,y:b.point.y+b.handleIn.y},b.point];
  const nodes=[-.8611363115940526,-.3399810435848563,.3399810435848563,.8611363115940526];
  const weights=[.3478548451374538,.6521451548625461,.6521451548625461,.3478548451374538];
  return s+nodes.reduce((v,node,j)=>{
    const t=(node+1)/2,u=1-t,p=lib.evaluateCubic(c,t);
    const dx=3*(u*u*(c[1].x-c[0].x)+2*u*t*(c[2].x-c[1].x)+t*t*(c[3].x-c[2].x));
    const dy=3*(u*u*(c[1].y-c[0].y)+2*u*t*(c[2].y-c[1].y)+t*t*(c[3].y-c[2].y));
    return v+weights[j]*(p.x*dy-p.y*dx)/4;
  },0);
},0),0));
const near=(a,b,tol=1e-4)=>assert.ok(Math.abs(a-b)<tol,`${a} != ${b}`);
/** 反转整条轮廓的顺序并交换入柄/出柄；相对向量无需取负，几何轨迹保持不变。 */
const reverseShape=shape=>shape.map(ring=>ring.slice().reverse().map(n=>({
  point:{...n.point},handleIn:{...n.handleOut},handleOut:{...n.handleIn},
})));

test('正向圆与反向圆：相交、包含、相切、不相交时四种运算与方向无关',()=>{
  const a=circle(0,0,100);
  for(const b of [circle(100,0,100),circle(15,0,40),circle(200,0,100),circle(300,0,70)]) {
    for(const op of ['UNION','INTERSECT','SUBTRACT','EXCLUDE']) {
      const expected=lib.booleanBezier(a,b,op);
      for(const [left,right] of [[reverseShape(a),b],[a,reverseShape(b)],[reverseShape(a),reverseShape(b)]]) {
        const actual=lib.booleanBezier(left,right,op);
        assert.equal(actual.length,expected.length,op);
        near(area(actual),area(expected),.01);
      }
    }
  }
  assert.equal(lib.inspectBezier(a,reverseShape(circle(100,0,100))).intersections.length,2);
});

test('同一个圆正反向完全重合：并/交得到原圆，差/排除为空',()=>{
  const a=circle(0,0,100),b=reverseShape(a);
  const copy=JSON.stringify([a,b]);
  for(const op of ['UNION','INTERSECT']) {
    const result=lib.booleanBezier(a,b,op);
    assert.equal(result.length,1);near(area(result),area(a),.01);
  }
  assert.deepEqual(lib.subtract(a,b),[]);
  assert.deepEqual(lib.exclude(a,b),[]);
  assert.equal(JSON.stringify([a,b]),copy);
  // 放在同一复合图形中属于 even-odd 填充：重复轮廓覆盖两次，内部会抵消。
  assert.deepEqual(lib.normalizeBezier([...a,...b]),[]);
});

test('反转圆形后每条三次曲线轨迹不变，参数方向相反',()=>{
  const ring=circle(0,0,100)[0],reversed=reverseShape([ring])[0];
  const controls=(a,b)=>[a.point,{x:a.point.x+a.handleOut.x,y:a.point.y+a.handleOut.y},
    {x:b.point.x+b.handleIn.x,y:b.point.y+b.handleIn.y},b.point];
  for(let i=0;i<ring.length;i++) {
    const a=ring[i],b=ring[(i+1)%ring.length];
    const j=reversed.findIndex(n=>n.point.x===b.point.x&&n.point.y===b.point.y);
    for(const t of [0,.2,.5,.8,1]) {
      const p=lib.evaluateCubic(controls(a,b),t);
      const q=lib.evaluateCubic(controls(reversed[j],reversed[(j+1)%ring.length]),1-t);
      near(p.x,q.x,1e-10);near(p.y,q.y,1e-10);
    }
  }
});
test('交叉矩形的四种运算',()=>{
  const a=rect(0,0,10,10),b=rect(5,5,10,10);
  for(const [op,expected] of [['UNION',175],['INTERSECT',25],['SUBTRACT',75],['EXCLUDE',150]])
    near(area(lib.booleanBezier(a,b,op)),expected);
});
test('圆形交点、内外边和曲线保留',()=>{
  const a=circle(0,0,100),b=circle(100,0,100),copy=JSON.stringify([a,b]);
  const data=lib.inspectBezier(a,b);
  assert.equal(data.intersections.length,2);
  assert.ok(data.edgesA.some(e=>e.location==='inside'));
  assert.ok(data.edgesA.some(e=>e.location==='outside'));
  const u=lib.union(a,b),i=lib.intersect(a,b),d=lib.subtract(a,b),x=lib.exclude(a,b);
  near(area(u)+area(i),2*area(a),.01);
  near(area(d)+area(i),area(a),.01);
  near(area(x),area(u)-area(i),.01);
  assert.ok(u.flat().some(n=>Math.hypot(n.handleOut.x,n.handleOut.y)>1));
  assert.equal(JSON.stringify([a,b]),copy);
});
test('不相交、包含、洞与空输入',()=>{
  const a=rect(0,0,10,10),b=rect(20,0,10,10),inner=rect(2,2,6,6);
  assert.equal(lib.union(a,b).length,2);assert.deepEqual(lib.intersect(a,b),[]);
  const hole=lib.subtract(a,inner);assert.equal(hole.length,2);near(area(hole),64);
  near(area(lib.union(hole,inner)),100);
  assert.deepEqual(lib.intersect(a,[]),[]);assert.deepEqual(lib.subtract([],a),[]);
  near(area(lib.union([],a)),100);
  assert.deepEqual(lib.booleanBezierMany([a,[],b],'INTERSECT'),[]);
});
test('完全重合、反向重合、共边和端点接触',()=>{
  const a=rect(0,0,10,10),rev=a.map(r=>r.slice().reverse().map(n=>({...n,handleIn:n.handleOut,handleOut:n.handleIn})));
  near(area(lib.union(a,a)),100);near(area(lib.intersect(a,rev)),100);
  assert.deepEqual(lib.exclude(a,a),[]);assert.deepEqual(lib.subtract(a,rev),[]);
  near(area(lib.union(a,rect(10,0,10,10))),200);
  near(area(lib.union(a,rect(10,10,10,10))),200);
});
test('自交蝴蝶轮廓拆闭环',()=>{
  const bow=polygon([[0,0],[10,10],[0,10],[10,0]]);
  const loops=lib.normalizeBezier(bow);assert.equal(loops.length,2);near(area(loops),50);
});
test('圆形完全重合和外相切',()=>{
  const a=circle(0,0,10);
  near(area(lib.union(a,a)),area(a));assert.deepEqual(lib.exclude(a,a),[]);
  near(area(lib.union(a,circle(20,0,10))),2*area(a),.01);
  assert.deepEqual(lib.intersect(a,circle(20,0,10)),[]);
});
test('De Casteljau 子曲线精确对应原参数',()=>{
  const c=[{x:0,y:0},{x:4,y:9},{x:8,y:-5},{x:10,y:0}],part=lib.subCubic(c,.2,.8);
  for(const t of [0,.1,.5,.9,1]){
    const a=lib.evaluateCubic(part,t),b=lib.evaluateCubic(c,.2+.6*t);
    near(a.x,b.x,1e-12);near(a.y,b.y,1e-12);
  }
});
test('同一圆轮廓采用不同曲线分段，正确处理部分重合',()=>{
  const a=circle(0,0,10),pieces=[];
  for(let i=0;i<a[0].length;i++){
    const n=a[0][i],b=a[0][(i+1)%a[0].length];
    const c=[n.point,{x:n.point.x+n.handleOut.x,y:n.point.y+n.handleOut.y},
      {x:b.point.x+b.handleIn.x,y:b.point.y+b.handleIn.y},b.point];
    pieces.push(...lib.splitCubic(c,.37));
  }
  const b=[pieces.map((c,i)=>{
    const prev=pieces[(i+pieces.length-1)%pieces.length];
    return {point:c[0],handleIn:{x:prev[2].x-prev[3].x,y:prev[2].y-prev[3].y},
      handleOut:{x:c[1].x-c[0].x,y:c[1].y-c[0].y}};
  })];
  near(area(lib.union(a,b)),area(a));near(area(lib.intersect(a,b)),area(a));
  assert.deepEqual(lib.subtract(a,b),[]);assert.deepEqual(lib.exclude(a,b),[]);
});
test('不同方向及位置圆轮廓满足布尔面积恒等式',()=>{
  const a=circle(3,-2,10);
  for(const [x,y,r] of [[4,5,8],[-4,1,12],[3,-2,5],[30,2,3]]){
    const b=circle(x,y,r),u=lib.union(a,b),i=lib.intersect(a,b),d=lib.subtract(a,b);
    near(area(u)+area(i),area(a)+area(b),.001);
    near(area(d)+area(i),area(a),.001);
  }
});
test('三组图形严格左结合，每一步使用上一步完整结果',()=>{
  const a=rect(0,0,10,10),b=rect(5,0,10,10),c=rect(2,0,2,10);
  const copy=JSON.stringify([a,b,c]);
  const sequence=lib.booleanBezierSequence([a,b,c],['UNION','SUBTRACT']);
  assert.equal(sequence.steps.length,2);
  near(area(sequence.steps[0].result),150);
  near(area(sequence.result),130);
  assert.strictEqual(sequence.steps[1].input,sequence.steps[0].result);
  assert.deepEqual(sequence.result,lib.subtract(lib.union(a,b),c));
  // 错误地对原始 B 做 B-C 再并入 A，会得到 150，和正确顺序不同。
  near(area(lib.union(a,lib.subtract(b,c))),150);
  assert.equal(JSON.stringify([a,b,c]),copy);
});
test('多步包含空集时继续运算，支持重新产生非空结果',()=>{
  const a=rect(0,0,10,10),b=rect(30,0,10,10),c=rect(5,5,3,3);
  const sequence=lib.booleanBezierSequence([a,b,c],['INTERSECT','UNION']);
  assert.deepEqual(sequence.steps[0].result,[]);
  near(area(sequence.result),9);
  assert.deepEqual(lib.booleanBezierSequence([],[]),{result:[],steps:[]});
  near(area(lib.booleanBezierSequence([a],[]).result),100);
  assert.throws(()=>lib.booleanBezierSequence([a,b,c],['UNION']),RangeError);
});
test('四种同操作的多图形顺序计算与既有 Many 接口一致',()=>{
  const shapes=[circle(-65,-50,115),circle(65,50,115),circle(65,-95,90),rect(-30,-30,120,80)];
  for(const operation of ['UNION','INTERSECT','SUBTRACT','EXCLUDE']) {
    const sequence=lib.booleanBezierSequence(shapes,[operation,operation,operation]);
    assert.equal(sequence.steps.length,3);
    assert.deepEqual(sequence.result,lib.booleanBezierMany(shapes,operation));
  }
});
test('Worker 引擎只重算变化后缀，切换观察步骤复用几何和诊断',()=>{
  const engine=new SequenceEngine();
  let inputs=[rect(0,0,10,10),rect(5,0,10,10),rect(2,2,5,5),rect(8,2,4,4)]
    .map((shape,id)=>({id,revision:0,shape,operation:'UNION'}));
  const first=engine.compute({version:1,inputs,step:2,inspect:true});
  assert.equal(first.error,'');assert.equal(first.recomputed,3);
  inputs=inputs.map((item,i)=>i===3?{...item,revision:1,shape:rect(8,3,5,5)}:item);
  const edit=engine.compute({version:2,inputs,step:2,inspect:true});
  assert.equal(edit.recomputed,1);assert.strictEqual(edit.steps[0],first.steps[0]);
  assert.strictEqual(edit.steps[1],first.steps[1]);assert.equal(first.steps.length,3);
  assert.deepEqual(edit.result,lib.booleanBezierMany(inputs.map(i=>i.shape),'UNION'));
  const observe=engine.compute({version:3,inputs,step:0,inspect:true});
  assert.equal(observe.recomputed,0);assert.ok(observe.analysis);
  const repeat=engine.compute({version:4,inputs,step:0,inspect:true});
  assert.strictEqual(repeat.analysis,observe.analysis);
  inputs=inputs.map((item,i)=>i===2?{...item,operation:'SUBTRACT'}:item);
  const change=engine.compute({version:5,inputs,step:2,inspect:false});
  assert.equal(change.recomputed,2);assert.equal(change.analysis,null);
  const remove=engine.compute({version:6,inputs:inputs.slice(0,3),step:1,inspect:false});
  assert.equal(remove.recomputed,0);assert.equal(remove.steps.length,2);
  const reorder=engine.compute({version:7,inputs:[inputs[1],inputs[0],inputs[2]],step:1,inspect:false});
  assert.equal(reorder.recomputed,2);assert.equal(reorder.error,'');
});
test('大坐标平移后保持四种运算面积与拓扑',()=>{
  for(const origin of [10000,1000000]) {
    const a=rect(origin,origin,10,10),b=rect(origin+5,origin+5,10,10);
    for(const [op,expected] of [['UNION',175],['INTERSECT',25],['SUBTRACT',75],['EXCLUDE',150]]) {
      const result=lib.booleanBezier(a,b,op);
      const local=result.map(r=>r.map(n=>({...n,point:{x:n.point.x-origin,y:n.point.y-origin}})));
      near(area(local),expected,.02);
    }
  }
});
