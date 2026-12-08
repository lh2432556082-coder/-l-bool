import { mkdirSync, writeFileSync } from 'node:fs';
import { union, intersect, subtract, exclude, inspectBezier, evaluateCubic } from '../dist-lib/index.js';

const colors = { Aoutside: '#7654ce', Boutside: '#3286bb', Ainside: '#df921f', Binside: '#16a282' };
/** 以四段三次贝塞尔生成图示输入，图示结果直接调用库计算，不使用手工近似结果。 */
function circle(x, y, r) {
  const k = r * .5522847498307936;
  return [[
    { point: { x: x+r, y }, handleIn: { x: 0, y: -k }, handleOut: { x: 0, y: k } },
    { point: { x, y: y+r }, handleIn: { x: k, y: 0 }, handleOut: { x: -k, y: 0 } },
    { point: { x: x-r, y }, handleIn: { x: 0, y: k }, handleOut: { x: 0, y: -k } },
    { point: { x, y: y-r }, handleIn: { x: -k, y: 0 }, handleOut: { x: k, y: 0 } },
  ]];
}
/** 把闭合锚点组转换为 SVG 三次曲线命令，保留全部控制柄。 */
function path(shape) {
  return shape.map(ring => ring.map((n,i) => {
    const b=ring[(i+1)%ring.length];
    return `${i?'':`M${n.point.x},${n.point.y}`} C${n.point.x+n.handleOut.x},${n.point.y+n.handleOut.y} ${b.point.x+b.handleIn.x},${b.point.y+b.handleIn.y} ${b.point.x},${b.point.y}`;
  }).join(' ')+' Z').join(' ');
}
/** 单段曲线的显示命令，用于分别给内边/外边着色。 */
function cubic(c) { return `M${c[0].x},${c[0].y} C${c[1].x},${c[1].y} ${c[2].x},${c[2].y} ${c[3].x},${c[3].y}`; }
/** 生成可在 GitHub 直接显示的独立 SVG，提供白色背景、中文字体回退与可访问标题。 */
function svg(title,w,h,body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="title"><title id="title">${title}</title><style>text{font-family:system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;fill:#34415a;font-size:16px}.title{font-size:20px;font-weight:700}.small{font-size:13px;fill:#79859b}.label{font-size:15px;font-weight:600}.point{fill:#179e68;stroke:white;stroke-width:3}path{stroke-linejoin:round;stroke-linecap:round}</style><rect width="100%" height="100%" fill="#f8faff"/>${body}</svg>\n`;
}
/** 带标题的图示卡片，避免 GitHub 明暗主题影响底色和对比度。 */
function card(x,y,w,h,title,subtitle) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="15" fill="white" stroke="#e1e6f0"/><text x="${x+22}" y="${y+34}" class="title">${title}</text><text x="${x+22}" y="${y+58}" class="small">${subtitle}</text>`;
}
/** 绘制双方原始轮廓，作为结果图中淡色虚线参考。 */
function originals(a,b) {
  return `<path d="${path(a)}" fill="none" stroke="#c5bbdf" stroke-width="1.4" stroke-dasharray="4 5"/><path d="${path(b)}" fill="none" stroke="#aac7d9" stroke-width="1.4" stroke-dasharray="4 5"/>`;
}
/** 标记库计算出的两个交点，P1/P2 位置在所有图示中保持一致。 */
function points(data) {
  return [...data.intersections].sort((a,b)=>a.point.y-b.point.y).map((hit,i)=>`<circle cx="${hit.point.x}" cy="${hit.point.y}" r="5.5" class="point"/><text x="${hit.point.x+10}" y="${hit.point.y+(i?30:-11)}" class="small">P${i+1}</text>`).join('');
}
/** 绘制选中贝塞尔边，可反向显示方向箭头。反向箭头用于差集 B 内边及排除内边。 */
function edgeDrawing(edges, arrows=false) {
  return edges.map(({edge,reverse=false})=>{
    const color=colors[edge.owner+edge.location],c=edge.controls;
    let result=`<path d="${cubic(c)}" fill="none" stroke="${color}" stroke-width="3.5"/>`;
    if(arrows) {
      const a=evaluateCubic(c,.46),b=evaluateCubic(c,.54),m=evaluateCubic(c,.5);
      const angle=Math.atan2(b.y-a.y,b.x-a.x)*180/Math.PI+(reverse?180:0);
      result+=`<path d="M-6,-4 L3,0 L-6,4" transform="translate(${m.x},${m.y}) rotate(${angle})" fill="none" stroke="${color}" stroke-width="2"/>`;
    }
    return result;
  }).join('');
}

const a=circle(-45,0,85),b=circle(45,0,85),data=inspectBezier(a,b);
const edges=[...data.edgesA,...data.edgesB];
mkdirSync('docs/images',{recursive:true});

let split=card(16,16,452,352,'01 · 两个贝塞尔图形相交','记录交点 P1、P2 在双方曲线上的参数位置');
split+=card(492,16,452,352,'02 · 沿交点切分，再判断内外','每条彩色边仍然是一段三次贝塞尔曲线');
split+=`<g transform="translate(242,210)"><path d="${path(a)}" fill="#7654ce0c" stroke="#7654ce" stroke-width="2"/><path d="${path(b)}" fill="#3286bb0c" stroke="#3286bb" stroke-width="2"/><text x="-123" y="-90" class="label">图形 A</text><text x="66" y="-90" class="label">图形 B</text>${points(data)}</g>`;
split+=`<g transform="translate(718,210)">${edgeDrawing(edges.map(edge=>({edge})))}${points(data)}<text x="-122" y="-91" class="label">A</text><text x="115" y="-91" class="label">B</text></g>`;
split+='<text x="44" y="344" class="small">交点将轮廓划为多个可单独选择的曲线段</text>';
[['A 外边','Aoutside'],['B 外边','Boutside'],['A 内边','Ainside'],['B 内边','Binside']].forEach(([label,key],i)=>{
  split+=`<line x1="${514+i*106}" y1="340" x2="${534+i*106}" y2="340" stroke="${colors[key]}" stroke-width="4"/><text x="${540+i*106}" y="344" class="small">${label}</text>`;
});
writeFileSync('docs/images/bezier-split.svg',svg('贝塞尔图形求交、按交点切分与内外边分类',960,384,split));

let operations='';
const definitions=[
  ['并集 A ∪ B','保留双方外边',union(a,b),e=>e.location==='outside',()=>false,'A 外边 → P → B 外边 → P → 闭合'],
  ['交集 A ∩ B','保留双方内边',intersect(a,b),e=>e.location==='inside',()=>false,'A 内边 → P → B 内边 → P → 闭合'],
  ['差集 A − B','A 外边 + 反向的 B 内边',subtract(a,b),e=>e.owner==='A'?e.location==='outside':e.location==='inside',e=>e.owner==='B','B 内边箭头反向，围成左侧剩余区域'],
  ['排除 A ⊕ B','并集 − 交集，只保留不重叠部分',exclude(a,b),()=>true,e=>e.location==='inside','中间重叠区域留空，形成两个闭合轮廓'],
];
definitions.forEach(([title,subtitle,result,keep,back,note],i)=>{
  const x=16+(i%2)*476,y=16+Math.floor(i/2)*354;
  operations+=card(x,y,452,338,title,subtitle);
  operations+=`<g transform="translate(${x+226},${y+178})">${originals(a,b)}<path d="${path(result)}" fill="#8060ce26" fill-rule="evenodd"/>${edgeDrawing(edges.filter(keep).map(edge=>({edge,reverse:back(edge)})),true)}${points(data)}</g>`;
  operations+=`<text x="${x+22}" y="${y+299}" class="small">${note}</text><text x="${x+22}" y="${y+320}" class="small">浅紫填充 = 结果区域 · 彩色实线/箭头 = 保留边及方向</text>`;
});
writeFileSync('docs/images/bezier-operations.svg',svg('并集、交集、差集和排除的选边与闭环方向图',960,724,operations));

const c=circle(55,50,64),r1=union(a,b),r2=subtract(r1,c);
let sequence='';
sequence+=card(16,16,292,302,'第 1 步 · A ∪ B','先合并前两个图形');
sequence+=card(334,16,292,302,'第 2 步 · R1 − C','把累计结果作为下一步输入');
sequence+=card(652,16,292,302,'最终 · (A ∪ B) − C','输出仍是闭合贝塞尔点组');
sequence+=`<g transform="translate(162,171) scale(.83)"><path d="${path(a)}" fill="#7654ce18" stroke="#7654ce" stroke-width="2"/><path d="${path(b)}" fill="#3286bb18" stroke="#3286bb" stroke-width="2"/>${points(data)}</g>`;
sequence+=`<g transform="translate(480,171) scale(.83)"><path d="${path(r1)}" fill="#8060ce26" stroke="#7654ce" stroke-width="2.5"/><path d="${path(c)}" fill="#e89c2817" stroke="#db942a" stroke-width="2" stroke-dasharray="5 4"/><text x="94" y="98" class="label">C</text></g>`;
sequence+=`<g transform="translate(798,171) scale(.83)"><path d="${path(r2)}" fill="#8060ce26" fill-rule="evenodd" stroke="#7654ce" stroke-width="2.5"/><path d="${path(c)}" fill="none" stroke="#d5c5a7" stroke-width="1" stroke-dasharray="4 5"/></g>`;
sequence+='<text x="39" y="294" class="small">R1 = A ∪ B</text><text x="357" y="294" class="small">R2 = R1 − C</text><text x="675" y="294" class="small">不能改成 A ∪ (B − C)</text>';
writeFileSync('docs/images/bezier-sequence.svg',svg('多个贝塞尔图形按顺序累积布尔运算',960,334,sequence));
console.log('已生成 3 张 README SVG 图示，结果路径来自库的真实计算。');
