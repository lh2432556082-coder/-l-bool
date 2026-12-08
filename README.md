# @l/bool

项目地址：[lh2432556082-coder/-l-bool](https://github.com/lh2432556082-coder/-l-bool.git)

## 布尔运算思路

核心思路是：**两个贝塞尔图形相交后，先计算交点，再按交点切分曲线，将切分后的边分成内边和外边，最后根据运算规则沿交点拼接成自闭合图形。** 整个过程保留贝塞尔曲线及控制柄，输出仍是贝塞尔点组，不转成直线点组。

![两个贝塞尔图形在 P1、P2 相交，按交点切分后用四种颜色标记双方的内边和外边](docs/images/bezier-split.svg)

左图先找到交点；右图把轮廓按交点切开。紫色、蓝色是双方外边，橙色、绿色是双方内边。接下来只需选择需要的边，并沿交点追踪闭环。

### 1. 求交点并切分贝塞尔边

对图形 A、B 的曲线求交，记录每个交点在双方曲线上的参数位置。按照参数顺序切分原曲线，得到以交点或原锚点为端点的多条贝塞尔边。切分使用 De Casteljau 算法，子曲线保留原曲线的几何形状。

### 2. 判断每条边在另一个图形的内部还是外部

- **A 的内边**：位于 B 内部的 A 边。
- **A 的外边**：位于 B 外部的 A 边。
- **B 的内边**：位于 A 内部的 B 边。
- **B 的外边**：位于 A 外部的 B 边。

没有额外交点的非重合子曲线，可以取其中点判断内外。重合边单独标记为 `boundary`，需要结合结果填充状态处理。

### 3. 根据运算规则组装闭合轮廓

以下描述对应两条边界正常穿过交点的情况；沿选中的边前进，在交点处选择下一条边，直到回到起点。若还有未遍历的边，就继续生成其他独立闭环。

![四种布尔运算的区域、保留边和行进方向：并集选外边，交集选内边，差集反转 B 内边，排除移除重叠区域](docs/images/bezier-operations.svg)

浅紫色填充表示运算结果，彩色实线表示选中的曲线边，箭头表示拼接方向，浅色虚线表示未保留的原始轮廓。对比左下角差集图与右上角交集图，可以看到 **B 内边的行进方向相反**。

| 运算 | 选择的边 | 沿交点拼接的直观方式 |
| --- | --- | --- |
| 并集 `A ∪ B` | A 的外边 + B 的外边 | A 外边 → 交点 → B 外边 → 交点 → … → 闭合 |
| 交集 `A ∩ B` | A 的内边 + B 的内边 | A 内边 → 交点 → B 内边 → 交点 → … → 闭合 |
| 差集 `A − B` | A 的外边 + 反向的 B 内边 | A 外边 → 交点 → 反向 B 内边 → 交点 → … → 闭合 |
| 排除 `A ⊕ B` | 并集减去交集 | 先理解为 `(A ∪ B) − (A ∩ B)`，保留仅属于其中一个图形的区域 |

差集中的 B 内边需要反向，才能与 A 的外边围成正确的结果区域；反向时同时交换入柄、出柄的角色。排除也可以直接根据双方填充状态是否不同来筛选、定向边界，与“并集减交集”等价，避免重复执行两次布尔运算。

相切、重合、完全包含或互不相交时，不能机械地在 A/B 之间交替切换。实现会比较每段边两侧的目标填充状态：只有一侧属于结果、另一侧不属于结果的边才保留，再沿连接关系追踪闭环。无交点时也能保留完整轮廓或生成孔洞；输出中的每条轮廓均独立闭合，多轮廓按 even-odd 规则填充。

### 4. 多个图形依次叠加运算

多组图形采用逐步累积的方式：先计算 A 与 B，再将结果与 C 运算，然后继续与 D 运算。

![多图形顺序示例：先将 A 与 B 求并集得到 R1，再用 R1 减去 C 得到最终结果](docs/images/bezier-sequence.svg)

```text
R1 = A op1 B
R2 = R1 op2 C
R3 = R2 op3 D
```

每一步的输入和输出都是相同的贝塞尔点组类型。即使某一步结果为空，也继续按下一步的运算规则计算。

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
