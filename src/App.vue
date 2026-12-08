<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { type BezierShape, type Cubic, type Operation, type Point } from './index';
import type { EngineRequest, EngineResult } from './demo/engine';
const operations: {
    id: Operation;
    name: string;
    symbol: string;
    description: string;
}[] = [
    { id: 'UNION', name: '并集', symbol: '∪', description: '保留两个图形覆盖的全部区域' },
    { id: 'INTERSECT', name: '交集', symbol: '∩', description: '只保留两个图形共同覆盖的区域' },
    { id: 'SUBTRACT', name: '减去', symbol: '−', description: '从图形 A 中移除图形 B 覆盖的区域' },
    { id: 'EXCLUDE', name: '排除', symbol: '⊕', description: '保留仅被一个图形覆盖的区域' },
];
const op = ref<Operation>('UNION');
const mode = ref<'result' | 'edges' | 'source'>('result');
const preset = ref('circles');
const showSources = ref(true), showPoints = ref(true), showHandles = ref(true);
const svg = ref<SVGSVGElement>();
const size = ref({ width: 900, height: 650 });
const camera = ref({ x: 0, y: 0, zoom: 1.5 });
/** 每组图形独立保存轮廓、平移量，以及加入累计结果时的运算；id 不随列表顺序变化。 */
interface DemoInput {
    id: number;
    shape: BezierShape;
    original: BezierShape;
    offset: Point;
    operation: Operation;
    revision: number;
}
const inputs = ref<DemoInput[]>([]);
let nextId = 1;
const selectedShape = ref<number | null>(null);
const selectedStep = ref<number | 'final'>('final');
const newKind = ref('circle');
const dragging = ref<number | 'pan' | null>(null);
/** 当前正在编辑的输入点地址；仅保存索引，拖动中始终更新原始输入而非派生结果。 */
const editing = ref<{
    id: number;
    ring: number;
    node: number;
    kind: 'point' | 'handleIn' | 'handleOut' | 'handles';
} | null>(null);
const space = ref(false);
// 以下 computed 都是带缓存的派生值，只在依赖发生变化时重新计算。
/** 将相机倍率转换为界面显示的百分数。 */
const percent = computed(() => Math.round(camera.value.zoom * 100));
/** 根据相机中心、倍率和画布实际像素尺寸计算 SVG 的世界坐标视口。 */
const viewBox = computed(() => {
    const { x, y, zoom } = camera.value, w = size.value.width / zoom, h = size.value.height / zoom;
    return `${x - w / 2} ${y - h / 2} ${w} ${h}`;
});
/** 生成四段三次贝塞尔组成的椭圆。x/y 是中心，rx/ry 是半径，使用常见的 kappa 圆弧近似构造输入示例。 */
function ellipse(x: number, y: number, rx: number, ry: number): BezierShape {
    const k = 0.5522847498307936;
    return [[
            { point: { x: x + rx, y }, handleIn: { x: 0, y: -ry * k }, handleOut: { x: 0, y: ry * k } },
            { point: { x, y: y + ry }, handleIn: { x: rx * k, y: 0 }, handleOut: { x: -rx * k, y: 0 } },
            { point: { x: x - rx, y }, handleIn: { x: 0, y: ry * k }, handleOut: { x: 0, y: -ry * k } },
            { point: { x, y: y - ry }, handleIn: { x: -rx * k, y: 0 }, handleOut: { x: rx * k, y: 0 } },
        ]];
}
/** 按预设生成多组初始轮廓，前三组相互叠加，后续围绕中心展开。 */
function baseShape(index: number): BezierShape {
    if (index === 0) {
        if (preset.value === 'ellipses')
            return ellipse(-55, -25, 150, 85);
        if (preset.value === 'hole')
            return [...ellipse(-35, 0, 145, 145), ...ellipse(-35, 0, 65, 65)];
        if (preset.value === 'contained')
            return ellipse(0, 0, 160, 140);
        return ellipse(-65, -50, 115, 115);
    }
    if (index === 1) {
        if (preset.value === 'ellipses')
            return ellipse(55, 25, 85, 150);
        if (preset.value === 'hole')
            return ellipse(90, 15, 105, 105);
        if (preset.value === 'contained')
            return ellipse(25, 5, 65, 65);
        return ellipse(65, 50, 115, 115);
    }
    if (preset.value === 'contained')
        return ellipse(10 - index * 8, 10, Math.max(20, 75 - index * 12), Math.max(20, 75 - index * 12));
    if (index === 2)
        return ellipse(65, -95, 90, 90);
    const angle = (index - 2) * 2.4;
    return ellipse(Math.cos(angle) * 120, Math.sin(angle) * 110, 85, 85);
}
/** 按 offset 平移整组锚点；控制柄是相对向量，因此保持不变。不修改原始预设数据。 */
function translate(shape: BezierShape, offset: Point): BezierShape {
    return shape.map(r => r.map(n => ({ ...n, point: { x: n.point.x + offset.x, y: n.point.y + offset.y } })));
}
/** 深复制锚点及相对控制柄，保留初始轮廓供“重置图形”恢复，避免和编辑数据共享引用。 */
function cloneShape(shape: BezierShape): BezierShape {
    return shape.map(ring => ring.map(node => ({ point: { ...node.point }, handleIn: { ...node.handleIn }, handleOut: { ...node.handleOut } })));
}
/** 用字母表示图形的运算顺序，超过 26 组后用 G27 等编号。 */
function shapeName(index: number): string { return index < 26 ? String.fromCharCode(65 + index) : 'G' + (index + 1); }
/** 为多组图形提供颜色，仅用于画布显示。 */
function shapeColor(index: number): string { return ['#a48ad2', '#d7a070', '#4eaaa2', '#729dd6', '#cb83a6', '#a3a050'][index % 6]!; }
/** 每组图形按版本缓存世界坐标及 SVG 路径；缩放、选中与调整其他图形时复用不变的数据。 */
const inputCache = new Map<number, {
    revision: number;
    shape: BezierShape;
    path: string;
}>();
/** 将变化的图形转换为世界坐标，并清除已删除图形的缓存。 */
const positioned = computed(() => {
    const live = new Set(inputs.value.map(item => item.id));
    for (const id of inputCache.keys())
        if (!live.has(id))
            inputCache.delete(id);
    return inputs.value.map((item, index) => {
        let cache = inputCache.get(item.id);
        if (!cache || cache.revision !== item.revision) {
            const shape = cloneShape(translate(item.shape, item.offset));
            cache = { revision: item.revision, shape, path: shapePath(shape) };
            inputCache.set(item.id, cache);
        }
        return { id: item.id, index, revision: item.revision, operation: item.operation, shape: cache.shape, path: cache.path };
    });
});
/** 选中图形画在最上层以便拖动；仅改变绘制顺序，不改变运算顺序。 */
const renderInputs = computed(() => [...positioned.value].sort((a, b) => Number(a.id === selectedShape.value) - Number(b.id === selectedShape.value)));
/** 后台结果使用浅响应式保存，避免 Vue 递归代理全部曲线点。 */
const sequence = shallowRef<EngineResult>({ version: 0, result: [], steps: [], analysis: null, error: '', ms: 0, recomputed: 0 });
const busy = ref(true);
let worker: Worker | undefined;
let requestFrame = 0, inFlight = false, version = 0;
let pending: EngineRequest | null = null;
/** 队列最多一个正在计算和一个最新快照；不堆积过时的拖动请求。 */
function dispatch() {
    if (!worker || inFlight || !pending)
        return;
    const request = pending;
    pending = null;
    inFlight = true;
    worker.postMessage(request);
}
/** 标记新版本并在下一帧提交；旧响应无法覆盖更新的编辑数据。 */
function scheduleCalculation() {
    version++;
    busy.value = true;
    if (requestFrame)
        return;
    requestFrame = requestAnimationFrame(() => {
        requestFrame = 0;
        pending = { version, inputs: positioned.value.map(item => ({ id: item.id, revision: item.revision, operation: item.operation, shape: item.shape })),
            step: stepIndex.value, inspect: mode.value === 'edges' || showPoints.value };
        dispatch();
    });
}
/** 最终结果随图形数量自动指向最后一步；删除图形后，中间步骤索引限制在有效范围内。 */
const stepIndex = computed(() => selectedStep.value === 'final' ? Math.max(0, inputs.value.length - 2) : Math.min(selectedStep.value, inputs.value.length - 2));
/** 当前步骤包含累计结果、新图形、运算类型以及本次输出。 */
const activeStep = computed(() => sequence.value.steps[stepIndex.value]);
/** 选取当前步骤供显示和导出；切换观察步骤不会重算整条运算链。 */
const calculation = computed(() => ({ shape: activeStep.value?.result ?? sequence.value.result, error: sequence.value.error, ms: sequence.value.ms }));
/** 求交诊断也来自后台；隐藏交点且不查看边分类时，不执行额外的诊断计算。 */
const analysis = computed(() => ({ data: sequence.value.analysis, error: '' }));
/** 结果路径只在后台产生新轮廓时生成，缩放和平移复用同一字符串。 */
const resultPath = computed(() => shapePath(calculation.value.shape));
/** 构建带括号的左结合公式，明确表达 (A op B) op C 的先后顺序。 */
const formula = computed(() => {
    let expression = 'A';
    for (let i = 1; i <= stepIndex.value + 1 && i < inputs.value.length; i++) {
        const symbol = operations.find(op => op.id === inputs.value[i]!.operation)!.symbol;
        expression = '(' + expression + ' ' + symbol + ' ' + shapeName(i) + ')';
    }
    return expression;
});
/** 将全局选定运算应用到所有步骤，各图形之后仍可单独修改运算类型。 */
function applyOperation(operation: Operation) { op.value = operation; inputs.value.forEach(item => { item.operation = operation; }); }
/** 切换示例时重建各组轮廓，保留图形数量和步骤操作，并恢复默认位置。 */
function loadPreset() {
    const count = inputs.value.length || 3;
    inputs.value = Array.from({ length: count }, (_, i) => {
        const shape = baseShape(i);
        return { id: nextId++, revision: 0, shape, original: cloneShape(shape), offset: { x: 0, y: 0 }, operation: inputs.value[i]?.operation ?? op.value };
    });
    selectedShape.value = inputs.value.at(-1)!.id;
    selectedStep.value = 'final';
    fit();
}
/** 向运算链末尾添加一个可独立拖动的圆、椭圆或矩形，默认使用全局操作。 */
function addShape() {
    const index = inputs.value.length, angle = (index - 2) * 2.4, x = Math.cos(angle) * 95, y = Math.sin(angle) * 95;
    let shape: BezierShape;
    if (newKind.value === 'rectangle')
        shape = [[[x - 80, y - 65], [x + 80, y - 65], [x + 80, y + 65], [x - 80, y + 65]].map(([x, y]) => ({ point: { x: x!, y: y! }, handleIn: { x: 0, y: 0 }, handleOut: { x: 0, y: 0 } }))];
    else
        shape = ellipse(x, y, newKind.value === 'ellipse' ? 125 : 90, newKind.value === 'ellipse' ? 65 : 90);
    const item = { id: nextId++, revision: 0, shape, original: cloneShape(shape), offset: { x: 0, y: 0 }, operation: op.value };
    inputs.value.push(item);
    selectedShape.value = item.id;
    selectedStep.value = 'final';
    fit();
}
/** 删除图形后按新的列表顺序重算；演示至少保留两组以便展示布尔运算。 */
function removeShape(index: number) {
    if (inputs.value.length <= 2)
        return;
    inputs.value.splice(index, 1);
    selectedStep.value = 'final';
    if (!inputs.value.some(item => item.id === selectedShape.value))
        selectedShape.value = inputs.value.at(-1)!.id;
}
/** 将一组图形上移或下移，操作跟随该图形，结果按新顺序重新累积。 */
function reorderShape(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= inputs.value.length)
        return;
    const [item] = inputs.value.splice(index, 1);
    inputs.value.splice(target, 0, item!);
    selectedStep.value = 'final';
}
/** 合并双方切分边以便在同一 SVG 图层逐边绘制。 */
const allEdges = computed(() => [...(analysis.value.data?.edgesA ?? []), ...(analysis.value.data?.edgesB ?? [])]);
/** 统计结果所有闭合轮廓的锚点总数，用于底部状态栏。 */
const resultAnchors = computed(() => calculation.value.shape.reduce((n, r) => n + r.length, 0));
/** 将四个绝对控制点转换为 SVG 的 M/C 命令，用于绘制单条分类后的曲线边。 */
function cubicPath(c: Cubic) {
    return `M ${c[0].x} ${c[0].y} C ${c[1].x} ${c[1].y} ${c[2].x} ${c[2].y} ${c[3].x} ${c[3].y}`;
}
/** 将锚点组转换为 SVG 三次曲线路径，每条子路径追加 Z 闭合。这里只生成显示命令，不改变算法输入或输出。 */
function shapePath(shape: BezierShape) {
    return shape.map(r => r.map((n, i) => {
        const next = r[(i + 1) % r.length]!;
        return `${i ? '' : `M ${n.point.x} ${n.point.y} `}C ${n.point.x + n.handleOut.x} ${n.point.y + n.handleOut.y} ${next.point.x + next.handleIn.x} ${next.point.y + next.handleIn.y} ${next.point.x} ${next.point.y}`;
    }).join(' ') + ' Z').join(' ');
}
/** 展开选中输入图形的可编辑点，保留轮廓/锚点索引以回写输入；运算生成的交点不作为输入点编辑。 */
const handleNodes = computed(() => positioned.value.filter(item => item.id === selectedShape.value).flatMap(item => item.shape.flatMap((ring, ringIndex) => ring.map((node, nodeIndex) => ({ ...node, id: item.id, ring: ringIndex, node: nodeIndex, name: shapeName(item.index) })))));
/** 计算所有输入图形的包围范围，为画布留出边距后居中，并自动设置合适的缩放比例。 */
function fit() {
    const points = positioned.value.flatMap(item => item.shape.flat().flatMap(n => [n.point,
        { x: n.point.x + n.handleIn.x, y: n.point.y + n.handleIn.y },
        { x: n.point.x + n.handleOut.x, y: n.point.y + n.handleOut.y }]));
    if (!points.length)
        return;
    const minX = Math.min(...points.map(p => p.x)), maxX = Math.max(...points.map(p => p.x));
    const minY = Math.min(...points.map(p => p.y)), maxY = Math.max(...points.map(p => p.y));
    camera.value = { x: (minX + maxX) / 2, y: (minY + maxY) / 2,
        zoom: Math.max(.1, Math.min(8, Math.min(size.value.width / (maxX - minX + 130), size.value.height / (maxY - minY + 130)))) };
}
/** 以鼠标所在位置为中心缩放，保持该位置对应的世界坐标不动；不传鼠标坐标时以画布中心缩放。限制为 10%～800%。 */
function zoomAt(factor: number, clientX?: number, clientY?: number) {
    const rect = svg.value?.getBoundingClientRect();
    const px = rect && clientX !== undefined ? clientX - rect.left - rect.width / 2 : 0;
    const py = rect && clientY !== undefined ? clientY - rect.top - rect.height / 2 : 0;
    const old = camera.value, zoom = Math.max(.1, Math.min(8, old.zoom * factor));
    camera.value = { x: old.x + px / old.zoom - px / zoom, y: old.y + py / old.zoom - py / zoom, zoom };
}
/** 将滚轮的像素/行/页滚动单位统一转换为连续缩放倍率，交给 zoomAt 实现跟随鼠标的缩放。 */
function wheel(event: WheelEvent) {
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.value.height : 1);
    zoomAt(Math.exp(-delta * .0015), event.clientX, event.clientY);
}
let pointer: {
    id: number;
    x: number;
    y: number;
} | null = null;
/** 开始指针拖动并捕获指针。通过稳定 id 移动对应图形，拖空白平移画布；空格或中键强制平移。 */
function start(event: PointerEvent, target: number | 'pan') {
    if (pointer || (event.button !== 0 && event.button !== 1))
        return;
    dragging.value = space.value || event.button === 1 ? 'pan' : target;
    if (typeof target === 'number' && dragging.value !== 'pan')
        selectedShape.value = target;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    svg.value?.setPointerCapture(event.pointerId);
}
/** 开始拖动输入锚点或控制柄。Alt 拖锚点可从零创建对称柄；空格/中键仍优先平移画布。 */
function startNode(event: PointerEvent, id: number, ring: number, node: number, kind: 'point' | 'handleIn' | 'handleOut') {
    if (pointer)
        return;
    event.preventDefault();
    start(event, id);
    if (!pointer || dragging.value === 'pan')
        return;
    editing.value = { id, ring, node, kind: kind === 'point' && event.altKey ? 'handles' : kind };
    if (editing.value.kind === 'handles') {
        const anchor = inputs.value.find(item => item.id === id)?.shape[ring]?.[node];
        if (anchor) {
            anchor.handleIn = { x: 0, y: 0 };
            anchor.handleOut = { x: 0, y: 0 };
            inputs.value.find(item => item.id === id)!.revision++;
        }
    }
}
/** 将屏幕位移转换为世界坐标；点拖动只修改相应锚点/柄，整体拖动修改偏移，空白拖动修改相机。 */
function applyMove(event: PointerEvent) {
    if (!pointer || pointer.id !== event.pointerId)
        return;
    if (event.clientX === pointer.x && event.clientY === pointer.y)
        return;
    const dx = (event.clientX - pointer.x) / camera.value.zoom, dy = (event.clientY - pointer.y) / camera.value.zoom;
    if (dragging.value === 'pan')
        camera.value = { ...camera.value, x: camera.value.x - dx, y: camera.value.y - dy };
    else if (editing.value) {
        const edit = editing.value, anchor = inputs.value.find(item => item.id === edit.id)?.shape[edit.ring]?.[edit.node];
        if (anchor) {
            if (edit.kind === 'handles') {
                anchor.handleOut = { x: anchor.handleOut.x + dx, y: anchor.handleOut.y + dy };
                anchor.handleIn = { x: -anchor.handleOut.x, y: -anchor.handleOut.y };
            }
            else {
                const value = anchor[edit.kind];
                anchor[edit.kind] = { x: value.x + dx, y: value.y + dy };
                if (event.shiftKey && edit.kind !== 'point') {
                    const opposite = edit.kind === 'handleIn' ? 'handleOut' : 'handleIn';
                    anchor[opposite] = { x: -anchor[edit.kind].x, y: -anchor[edit.kind].y };
                }
            }
        }
    }
    else {
        const item = inputs.value.find(item => item.id === dragging.value);
        if (item)
            item.offset = { x: item.offset.x + dx, y: item.offset.y + dy };
    }
    if (dragging.value !== 'pan') {
        const item = inputs.value.find(item => item.id === dragging.value);
        if (item)
            item.revision++;
    }
    pointer.x = event.clientX;
    pointer.y = event.clientY;
}
let moveFrame = 0, latestMove: PointerEvent | null = null;
/** 每帧只处理最后一个指针样本，合并高频鼠标/触控事件；累计位移不会丢失。 */
function move(event: PointerEvent) {
    if (!pointer || pointer.id !== event.pointerId)
        return;
    latestMove = event;
    if (!moveFrame)
        moveFrame = requestAnimationFrame(() => { moveFrame = 0; const latest = latestMove; latestMove = null; if (latest)
            applyMove(latest); });
}
/** 结束前同步提交最后一个位置，确保快速松手时也精确落在最终坐标。 */
function flushMove(event?: PointerEvent) {
    if (moveFrame)
        cancelAnimationFrame(moveFrame);
    moveFrame = 0;
    const latest = event ?? latestMove;
    latestMove = null;
    if (latest)
        applyMove(latest);
}
/** 结束当前指针的拖动并释放捕获，防止鼠标离开画布后仍持续移动图形。 */
function stop(event: PointerEvent) {
    if (pointer?.id !== event.pointerId)
        return;
    flushMove(event.type === 'pointerup' ? event : undefined);
    if (svg.value?.hasPointerCapture(event.pointerId))
        svg.value.releasePointerCapture(event.pointerId);
    pointer = null;
    dragging.value = null;
    editing.value = null;
}
/** 恢复每组初始锚点、控制柄和偏移，保留图形数量、顺序和各步骤运算。 */
function reset() { inputs.value.forEach(item => { item.offset = { x: 0, y: 0 }; item.shape = cloneShape(item.original); item.revision++; }); selectedStep.value = 'final'; fit(); }
/** 处理快捷键：空格切换平移模式，+/- 缩放，0 适应画布；在表单控件中输入时不拦截按键。 */
function key(event: KeyboardEvent) {
    if ((event.target as HTMLElement)?.closest('input, select, textarea, button'))
        return;
    if (event.code === 'Space') {
        event.preventDefault();
        space.value = event.type === 'keydown';
    }
    if (event.type !== 'keydown')
        return;
    if (event.key === '+' || event.key === '=')
        zoomAt(1.2);
    if (event.key === '-')
        zoomAt(1 / 1.2);
    if (event.key === '0')
        fit();
}
/** 窗口失焦或指针捕获丢失时清理拖动/空格状态，避免交互模式卡住。 */
function blur() { flushMove(); space.value = false; pointer = null; dragging.value = null; editing.value = null; }
/** 把当前运算输出序列化为贝塞尔 JSON 文件下载，随后释放临时 Blob URL。 */
function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(calculation.value.shape, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `bezier-${op.value.toLowerCase()}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
loadPreset();
// 仅输入快照、当前步骤或诊断开关变化时请求几何计算，镜头变化不会触发。
watch([positioned, stepIndex, mode, showPoints], scheduleCalculation, { flush: 'post' });
let observer: ResizeObserver | undefined;
// 挂载后测量 SVG 实际尺寸，监听容器变化，并注册全局快捷键和失焦清理。
onMounted(() => {
    worker = new Worker(new URL('./demo/boolean.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<EngineResult>) => {
        inFlight = false;
        if (event.data.version === version) {
            sequence.value = event.data;
            busy.value = false;
        }
        dispatch();
    };
    worker.onerror = () => { inFlight = false; busy.value = false; sequence.value = { ...sequence.value, error: '后台计算线程异常，请刷新页面重试' }; };
    scheduleCalculation();
    if (svg.value) {
        observer = new ResizeObserver(([entry]) => {
            if (entry)
                size.value = { width: entry.contentRect.width, height: entry.contentRect.height };
        });
        observer.observe(svg.value);
        const rect = svg.value.getBoundingClientRect();
        size.value = { width: rect.width, height: rect.height };
        fit();
    }
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', key);
    window.addEventListener('blur', blur);
});
// 离开页面时释放尺寸监听和全局事件，避免重复注册与内存泄漏。
onBeforeUnmount(() => { worker?.terminate(); if (requestFrame)
    cancelAnimationFrame(requestFrame); if (moveFrame)
    cancelAnimationFrame(moveFrame); observer?.disconnect(); window.removeEventListener('keydown', key); window.removeEventListener('keyup', key); window.removeEventListener('blur', blur); });
</script>

<template>
  <div class="studio">
    <header class="topbar">
      <div class="brand"><span class="brand-icon">∩</span><strong>Bezier Lab</strong><span class="divider"></span><span class="subtitle">曲线布尔实验室</span></div>
      <span class="engine-badge"><i></i> 纯 TypeScript · 保留贝塞尔曲线</span>
    </header>
    <main class="workspace">
      <aside class="sidebar">
        <div class="section-heading"><span class="eyebrow">PLAYGROUND / 01</span><h1>让曲线相遇。</h1><p>多个图形按顺序叠加，每一步都以上一步的结果继续运算。</p></div>
        <section><h2>批量设置运算</h2><div class="operations">
          <button v-for="item in operations" :key="item.id" :class="['operation', { active: inputs.slice(1).every(input => input.operation === item.id) }]" :aria-pressed="inputs.slice(1).every(input => input.operation === item.id)" @click="applyOperation(item.id)"><span class="op-symbol">{{ item.symbol }}</span><span>{{ item.name }}</span><small>{{ item.id }}</small></button>
        </div><p class="operation-description">应用到全部步骤，也可在下方逐步设置。</p></section>
        <section><h2><label for="preset">示例图形</label></h2><select id="preset" v-model="preset" @change="loadPreset"><option value="circles">相交的圆</option><option value="ellipses">交错的椭圆</option><option value="hole">带孔洞的图形</option><option value="contained">包含关系</option></select></section>
        <section class="shape-list"><h2>图形顺序 <span>{{ inputs.length }} 组</span></h2>
          <ol><li v-for="(item,index) in inputs" :key="item.id" :class="{selected:selectedShape===item.id}">
            <div class="shape-row"><button class="select-shape" :aria-pressed="selectedShape===item.id" @click="selectedShape=item.id"><i class="swatch" :style="{background:shapeColor(index)}"></i>图形 {{ shapeName(index) }}</button>
              <div class="row-actions"><button :disabled="index===0" :aria-label="'上移图形 '+shapeName(index)" @click="reorderShape(index,-1)">↑</button><button :disabled="index===inputs.length-1" :aria-label="'下移图形 '+shapeName(index)" @click="reorderShape(index,1)">↓</button><button :disabled="inputs.length<=2" :aria-label="'删除图形 '+shapeName(index)" @click="removeShape(index)">×</button></div>
            </div><div v-if="index===0" class="step-hint">起始图形</div><label v-else class="step-operation"><span>上一步结果</span><select v-model="item.operation" :aria-label="'图形 '+shapeName(index)+' 的运算'"><option v-for="operation in operations" :key="operation.id" :value="operation.id">{{ operation.symbol }} {{ operation.name }}</option></select><span>{{ shapeName(index) }}</span></label>
          </li></ol>
          <div class="add-shape-row"><select v-model="newKind" aria-label="新增图形类型"><option value="circle">圆形</option><option value="ellipse">椭圆</option><option value="rectangle">矩形</option></select><button @click="addShape">＋ 添加图形</button></div>
        </section>
        <section><h2>显示与编辑</h2><label class="toggle-row"><span>原始轮廓 <small>全部输入</small></span><input v-model="showSources" type="checkbox"></label><label class="toggle-row"><span>当前步骤交点</span><input v-model="showPoints" type="checkbox"></label><label class="toggle-row"><span>编辑输入锚点与控制柄</span><input v-model="showHandles" type="checkbox"></label></section>
        <p v-if="showHandles" class="editing-help">在列表选中图形后编辑输入点。<br>Alt 拖锚点创建柄，Shift 拖柄保持对称。</p>
        <div class="sidebar-bottom"><button class="export-button" :disabled="busy || !!calculation.error" @click="download">↓ 导出当前步骤 JSON</button><p>输入与输出均保留锚点和控制柄。</p></div>
      </aside>
      <div class="canvas-panel">
        <div class="canvas-toolbar"><div class="view-tabs"><button v-for="tab in ([['result','运算结果'],['edges','边分类'],['source','原始图形']] as const)" :key="tab[0]" :class="{ active: mode === tab[0] }" :aria-pressed="mode === tab[0]" @click="mode = tab[0]">{{ tab[1] }}</button></div><button class="reset-button" @click="reset">↺ 重置图形</button></div>
        <div class="sequence-bar"><span>顺序累积</span><select v-model="selectedStep" aria-label="查看运算步骤"><option value="final">最终结果 · 第 {{ inputs.length-1 }} 步</option><option v-for="(_,index) in inputs.slice(1)" :key="index" :value="index">第 {{ index+1 }} 步 · 加入 {{ shapeName(index+1) }}</option></select><code :title="formula">{{ formula }}</code></div>
        <div class="drawing-area">
          <svg ref="svg" class="canvas" :class="{ dragging: dragging, panning: space || dragging === 'pan' }" :viewBox="viewBox" aria-label="可拖动、可缩放的贝塞尔布尔运算画布" @wheel.prevent="wheel" @pointerdown="start($event, 'pan')" @pointermove="move" @pointerup="stop" @pointercancel="stop" @lostpointercapture="blur">
            <defs><pattern id="dots" :width="24" :height="24" patternUnits="userSpaceOnUse"><circle cx="0" cy="0" :r=".8/camera.zoom" fill="#cbd2df" /></pattern></defs>
            <rect :x="camera.x-size.width/camera.zoom/2" :y="camera.y-size.height/camera.zoom/2" :width="size.width/camera.zoom" :height="size.height/camera.zoom" fill="url(#dots)" />
            <g v-if="showSources || mode !== 'result'" class="source-shapes">
              <g v-for="item in renderInputs" :key="item.id" :opacity="mode!=='source' && item.index>stepIndex+1 ? .25 : 1">
                <path :d="item.path" class="input-path" :style="{fill:shapeColor(item.index)+'16',stroke:shapeColor(item.index),strokeWidth:item.id===selectedShape?2.2:1.4}" fill-rule="evenodd" @pointerdown.stop="start($event,item.id)" />
                <text v-if="item.shape[0]?.[0]" :x="item.shape[0][0].point.x+10/camera.zoom" :y="item.shape[0][0].point.y-8/camera.zoom" :font-size="12/camera.zoom" :fill="shapeColor(item.index)" class="shape-label" @pointerdown.stop="start($event,item.id)">{{ shapeName(item.index) }}</text>
              </g>
            </g>
            <path v-if="mode === 'result'" :d="resultPath" :opacity="busy ? .55 : 1" class="result-path" fill-rule="evenodd" pointer-events="none" />
            <g v-if="mode === 'edges'" pointer-events="none"><path v-for="(edge,i) in allEdges" :key="i" :d="cubicPath(edge.controls)" :class="['classified-edge',edge.location]" /></g>
            <g v-if="showHandles" class="editable-nodes">
              <g v-for="n in handleNodes" :key="n.id+'-'+n.ring+'-'+n.node" :data-anchor="n.name+'-'+n.ring+'-'+n.node">
                <line v-for="(h,j) in [n.handleIn,n.handleOut]" :key="j" :x1="n.point.x" :y1="n.point.y" :x2="n.point.x+h.x" :y2="n.point.y+h.y" class="handle-line" pointer-events="none"/>
                <g v-for="kind in (['handleIn','handleOut'] as const)" :key="kind" class="editable-handle" :data-handle="kind" @pointerdown.stop="startNode($event,n.id,n.ring,n.node,kind)">
                  <title>{{ n.name }} · 锚点 {{ n.node+1 }} · {{ kind==='handleIn'?'入柄':'出柄' }}（Shift 拖动保持对称）</title>
                  <circle :cx="n.point.x+n[kind].x" :cy="n.point.y+n[kind].y" :r="10/camera.zoom" fill="transparent" class="point-hit"/>
                  <circle :cx="n.point.x+n[kind].x" :cy="n.point.y+n[kind].y" :r="4/camera.zoom" class="handle-dot"/>
                </g>
                <g class="editable-anchor" @pointerdown.stop="startNode($event,n.id,n.ring,n.node,'point')">
                  <title>{{ n.name }} · 锚点 {{ n.node+1 }}（Alt 拖动创建控制柄）</title>
                  <rect :x="n.point.x-10/camera.zoom" :y="n.point.y-10/camera.zoom" :width="20/camera.zoom" :height="20/camera.zoom" fill="transparent" class="point-hit"/>
                  <rect :x="n.point.x-4/camera.zoom" :y="n.point.y-4/camera.zoom" :width="8/camera.zoom" :height="8/camera.zoom" class="anchor-dot"/>
                </g>
              </g>
            </g>
            <g v-if="showPoints" pointer-events="none"><g v-for="(hit,i) in analysis.data?.intersections ?? []" :key="i"><circle :cx="hit.point.x" :cy="hit.point.y" :r="8/camera.zoom" fill="#fff"/><circle :cx="hit.point.x" :cy="hit.point.y" :r="4.5/camera.zoom" fill="#16a46b"/><text :x="hit.point.x+12/camera.zoom" :y="hit.point.y-12/camera.zoom" :font-size="11/camera.zoom" class="intersection-label">P{{ i+1 }}</text></g></g>
          </svg>
          <div class="canvas-caption"><span class="live-dot"></span>{{ mode === 'edges' ? '当前步骤：累计结果与新图形的边分类' : mode === 'source' ? '拖动任意图形开始探索' : `第 ${stepIndex+1} 步 · 累计结果` }}<span v-if="mode === 'edges'" class="edge-legend"><i class="outside"></i>外边 <i class="inside"></i>内边 <i class="boundary"></i>重合边</span></div>
          <div v-if="calculation.error || analysis.error" class="error-message" role="alert">{{ calculation.error || analysis.error }}</div>
          <div v-else-if="!busy && mode === 'result' && !calculation.shape.length" class="empty-result">当前结果为空 <span>试着移动图形，改变它们的位置关系</span></div>
          <div class="canvas-help">拖方点移动锚点 · 拖圆点调整柄 · 滚轮缩放</div>
          <div class="zoom-controls"><button aria-label="缩小" title="缩小 (-)" @click="zoomAt(1/1.2)">−</button><button class="zoom-value" title="恢复 100%" @click="zoomAt(1/camera.zoom)">{{ percent }}%</button><button aria-label="放大" title="放大 (+)" @click="zoomAt(1.2)">+</button><span></span><button class="fit-button" title="适应画布 (0)" @click="fit">适应</button></div>
        </div>
        <footer class="statusbar"><div><span class="status-dot"></span>{{ busy ? '正在更新…' : '实时运算' }}<span class="status-divider">/</span>{{ calculation.ms.toFixed(1) }} ms <span v-if="!busy" :title="'本次实际重算的后续步骤数'">· 重算 {{ sequence.recomputed }} 步</span></div><div><span>交点 <b>{{ analysis.data?.intersections.length ?? '—' }}</b></span><span>闭合轮廓 <b>{{ calculation.shape.length }}</b></span><span>贝塞尔锚点 <b>{{ resultAnchors }}</b></span></div></footer>
      </div>
    </main>
  </div>
</template>
