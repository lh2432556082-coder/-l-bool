# @l/bool

项目地址：[lh2432556082-coder/-l-bool](https://github.com/lh2432556082-coder/-l-bool.git)

## 基础使用

输入、输出均为 `BezierShape`（`{ point, handleIn, handleOut }[][]`）。每个内层数组自动闭合，控制柄为相对锚点的偏移；多轮廓使用 even-odd 填充规则。

```ts
import {
  union,
  intersect,
  subtract,
  exclude,
  type BezierShape,
} from "@goldenswords/bool";

// 用四段三次贝塞尔构造一个圆形示例。
function circle(x: number, y: number, radius: number): BezierShape {
  const k = radius * 0.5522847498307936;

  return [
    [
      {
        point: { x: x + radius, y },
        handleIn: { x: 0, y: -k },
        handleOut: { x: 0, y: k },
      },
      {
        point: { x, y: y + radius },
        handleIn: { x: k, y: 0 },
        handleOut: { x: -k, y: 0 },
      },
      {
        point: { x: x - radius, y },
        handleIn: { x: 0, y: k },
        handleOut: { x: 0, y: -k },
      },
      {
        point: { x, y: y - radius },
        handleIn: { x: -k, y: 0 },
        handleOut: { x: k, y: 0 },
      },
    ],
  ];
}

const a = circle(0, 0, 100);
const b = circle(100, 0, 100);
const c = circle(50, 80, 70);

const merged = union(a, b); // 并集 A ∪ B
const common = intersect(a, b); // 交集 A ∩ B
const difference = subtract(a, b); // 差集 A − B
const exclusive = exclude(a, b); // 排除 (A ∪ B) − (A ∩ B)

console.log({ merged, common, difference, exclusive });
// 每个结果仍是贝塞尔锚点组，不是折线点组；空结果为 []。
```

## 多图形顺序运算

以下示例沿用上面的 `a`、`b`、`c`。

```ts
import { booleanBezierMany, booleanBezierSequence } from "@goldenswords/bool";

// 所有步骤使用同一种运算：(A ∪ B) ∪ C。
const allMerged = booleanBezierMany([a, b, c], "UNION");

// 从第一个图形依次减去其余图形：(A − B) − C。
const allSubtracted = booleanBezierMany([a, b, c], "SUBTRACT");

// 每一步使用不同运算：(A ∪ B) − C。
// 操作数量必须等于图形数量减一。
const { result, steps } = booleanBezierSequence(
  [a, b, c],
  ["UNION", "SUBTRACT"],
);

console.log(steps[0]?.result); // A ∪ B
console.log(steps[1]?.input); // 上一步的累计结果
console.log(result); // (A ∪ B) − C
console.log({ allMerged, allSubtracted });
```

## 查看交点与切分边

以下示例沿用上面的 `a`、`b`。

```ts
import { inspectBezier } from "@goldenswords/bool";

const { intersections, edgesA, edgesB } = inspectBezier(a, b);

for (const hit of intersections) {
  console.log(hit.point); // 交点坐标
  console.log(hit.a); // A 的轮廓编号、曲线编号及交点参数 time
  console.log(hit.b); // B 的轮廓编号、曲线编号及交点参数 time
}

for (const edge of [...edgesA, ...edgesB]) {
  console.log(edge.controls); // 子曲线的四个绝对控制点
  console.log(edge.location); // inside / outside / boundary
}
```

## 统一入口与精度设置

以下示例沿用上面的 `a`、`b`。

```ts
import { booleanBezier, normalizeBezier } from "@goldenswords/bool";

const output = booleanBezier(a, b, "UNION", {
  tolerance: 1e-7, // 绝对坐标容差
  maxIntersectionNodes: 1_000_000, // 求交搜索节点上限
});

// 消除自交，并拆为独立闭合轮廓；输入也可以包含多个轮廓。
const closedLoops = normalizeBezier(a);

console.log({ output, closedLoops });
```
