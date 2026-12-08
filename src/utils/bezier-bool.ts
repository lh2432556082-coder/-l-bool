/** 纯 TypeScript 三次贝塞尔布尔运算，无运行时依赖。 */
export interface Point {
  x: number;
  y: number;
}

/** handleIn / handleOut 是相对 point 的向量。 */
export interface BezierPoint {
  point: Point;
  handleIn: Point;
  handleOut: Point;
}

export type BezierShape = BezierPoint[][];

export type Operation = "UNION" | "INTERSECT" | "SUBTRACT" | "EXCLUDE";

export type Cubic = [Point, Point, Point, Point];

export interface Options {
  /** 绝对坐标容差；默认根据包围盒尺度计算。小于容差的特征不保证保留。 */
  tolerance?: number;
  /** 求交搜索节点上限；超出时抛错，避免返回不完整轮廓。 */
  maxIntersectionNodes?: number;
}

export interface CurveAddress {
  owner: "A" | "B";
  ring: number;
  curve: number;
}

export interface Intersection {
  point: Point;
  a: CurveAddress & {
    time: number;
  };
  b: CurveAddress & {
    time: number;
  };
}

export interface SplitEdge extends CurveAddress {
  from: number;
  to: number;
  controls: Cubic;
  location: "inside" | "outside" | "boundary";
}

interface Edge extends CurveAddress {
  c: Cubic;
  cuts: number[];
  ray?: ReturnType<typeof prepareRay>;
}

/** 创建二维坐标对象。后续向量计算统一通过它生成新点，不修改输入。 */
const p = (x: number, y: number): Point => ({ x, y });

/** 向量相加：用于把相对控制柄转换为绝对控制点，或平移一个点。 */
const add = (a: Point, b: Point) => p(a.x + b.x, a.y + b.y);

/** 向量相减：返回从 b 指向 a 的向量，也用于把绝对控制点还原为相对柄。 */
const sub = (a: Point, b: Point) => p(a.x - b.x, a.y - b.y);

/** 将向量 a 乘以标量 k，用于缩放方向、法线和插值权重。 */
const mul = (a: Point, k: number) => p(a.x * k, a.y * k);

/** 二维叉积。符号表示转向，绝对值表示平行四边形面积；用于平行判断和求交方程。 */
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x;

/** 二维点积。用于判断控制点在线段方向上的投影是否落在端点之间。 */
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;

/** 两点的欧氏距离，单位与输入坐标相同；用于容差判断和交点合并。 */
const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** 线性插值 (1-t)*a+t*b。t=0 得到 a，t=1 得到 b，是 De Casteljau 切分的基本操作。 */
const mix = (a: Point, b: Point, t: number) => add(mul(a, 1 - t), mul(b, t));

/** 反转三次曲线的四个控制点，几何轨迹不变、行进方向相反。差集和边界定向会使用它。 */
const reverse = (c: Cubic): Cubic => [c[3], c[2], c[1], c[0]];

/** 使用 De Casteljau 在参数 t∈[0,1] 处分割曲线 c。返回前半段和后半段，保留原曲线的几何形状。 */
export function splitCubic(c: Cubic, t: number): [Cubic, Cubic] {
  const a = mix(c[0], c[1], t),
    b = mix(c[1], c[2], t),
    d = mix(c[2], c[3], t);
  const e = mix(a, b, t),
    f = mix(b, d, t),
    g = mix(e, f, t);
  return [
    [c[0], a, e, g],
    [g, f, d, c[3]],
  ];
}

/** 直接以 Bernstein 基计算 B(t)，只分配一个结果点，避免求值时创建整棵 De Casteljau 中间点。 */
export const evaluateCubic = (c: Cubic, t: number): Point => {
  const u = 1 - t,
    a = u * u * u,
    b = 3 * u * u * t,
    d = 3 * u * t * t,
    e = t * t * t;
  return p(
    a * c[0].x + b * c[1].x + d * c[2].x + e * c[3].x,
    a * c[0].y + b * c[1].y + d * c[2].y + e * c[3].y,
  );
};

/** 提取原曲线参数区间 [from,to] 对应的完整三次子曲线，并将该子曲线重新参数化到 [0,1]。 */
export function subCubic(c: Cubic, from: number, to: number): Cubic {
  if (from === 0 && to === 1) return c.map((v) => ({ ...v })) as Cubic;
  if (from === 1) return [c[3], c[3], c[3], c[3]];
  return splitCubic(splitCubic(c, from)[1], (to - from) / (1 - from))[0];
}

/** 计算 B′(t)，即曲线在参数 t 的切向量。方向用于边界法线，长度用于选择采样距离。 */
function derivative(c: Cubic, t: number): Point {
  return mul(
    add(
      add(
        mul(sub(c[1], c[0]), (1 - t) ** 2),
        mul(sub(c[2], c[1]), 2 * (1 - t) * t),
      ),
      mul(sub(c[3], c[2]), t * t),
    ),
    3,
  );
}

/** 求 a*x²+b*x+c=0 的实根。退化为一次方程时单独处理，并使用稳定公式减少相消误差。 */
function quadratic(a: number, b: number, c: number): number[] {
  if (Math.abs(a) < 1e-15 * Math.max(Math.abs(b), Math.abs(c), 1e-300))
    return b ? [-c / b] : [];
  const d = b * b - 4 * a * c;
  if (d < 0) return [];
  const q = -0.5 * (b + (b < 0 ? -1 : 1) * Math.sqrt(d));
  return q ? [q / a, c / q] : [-b / (2 * a)];
}

/** 把指定 x/y 轴的贝塞尔控制点转换为幂基系数 [a,b,c,d]，对应 a*t³+b*t²+c*t+d。 */
function coefficients(
  c: Cubic,
  axis: "x" | "y",
): [number, number, number, number] {
  const [a, b, d, e] = c.map((v) => v[axis]) as [
    number,
    number,
    number,
    number,
  ];
  return [-a + 3 * b - 3 * d + e, 3 * a - 6 * b + 3 * d, -3 * a + 3 * b, a];
}

/** 求指定坐标轴在 (0,1) 内的导数零点。这些参数把曲线分成坐标单调的区间，便于可靠求根。 */
function extrema(c: Cubic, axis: "x" | "y"): number[] {
  const [a, b, d] = coefficients(c, axis);
  return quadratic(3 * a, 2 * b, d).filter((t) => t > 0 && t < 1);
}

/** 求 B(t)[axis]=value 在 [0,1] 内的参数根。先按极值切成单调区间，再二分，包含端点和相切根。 */
function roots(c: Cubic, axis: "x" | "y", value: number): number[] {
  const ts = [0, ...extrema(c, axis).sort((a, b) => a - b), 1];
  const result: number[] = [];
  /** 求根残差：为零表示曲线在指定轴上到达目标坐标。 */
  const f = (t: number) => evaluateCubic(c, t)[axis] - value;
  const tiny = Math.max(...c.map((v) => Math.abs(v[axis] - value)), 1) * 1e-14;
  for (const t of ts) if (Math.abs(f(t)) <= tiny) result.push(t);
  for (let i = 1; i < ts.length; i++) {
    let lo = ts[i - 1]!,
      hi = ts[i]!;
    const sign = f(lo);
    if (sign * f(hi) >= 0) continue;
    for (let j = 0; j < 52; j++) {
      const m = (lo + hi) / 2;
      if (f(m) * sign > 0) lo = m;
      else hi = m;
    }
    result.push((lo + hi) / 2);
  }
  return unique(result);
}

/** 将曲线参数升序排列，并合并相差不超过 1e-10 的参数，避免生成零长度参数区间。会排序传入数组。 */
function unique(ts: number[]): number[] {
  return ts
    .sort((a, b) => a - b)
    .filter((t, i, arr) => !i || t - arr[i - 1]! > 1e-10);
}

/** 查找给定 point 对应的曲线参数。先在变化较大的轴上求根，再用二维距离 tol 过滤伪解。 */
function pointTimes(c: Cubic, point: Point, tol: number): number[] {
  const bounds = box(c);
  if (
    point.x < bounds.x0 - tol ||
    point.x > bounds.x1 + tol ||
    point.y < bounds.y0 - tol ||
    point.y > bounds.y1 + tol
  )
    return [];
  const axis =
    Math.max(...c.map((v) => v.x)) - Math.min(...c.map((v) => v.x)) >
    Math.max(...c.map((v) => v.y)) - Math.min(...c.map((v) => v.y))
      ? "x"
      : "y";
  return roots(c, axis, point[axis]).filter(
    (t) => dist(evaluateCubic(c, t), point) <= tol,
  );
}

/** 校验锚点和柄坐标，将每个闭合轮廓转换为带来源信息的三次曲线 Edge。最后一个锚点自动连接第一个。 */
function collect(shape: BezierShape, owner: "A" | "B"): Edge[] {
  const edges: Edge[] = [];
  shape.forEach((ring, ringIndex) => {
    for (const n of ring)
      for (const v of [n.point, n.handleIn, n.handleOut]) {
        if (!v || !Number.isFinite(v.x) || !Number.isFinite(v.y))
          throw new TypeError("锚点和控制柄坐标必须有限");
      }
    ring.forEach((a, curve) => {
      const b = ring[(curve + 1) % ring.length]!;
      edges.push({
        owner,
        ring: ringIndex,
        curve,
        cuts: [0, 1],
        c: [
          { ...a.point },
          add(a.point, a.handleOut),
          add(b.point, b.handleIn),
          { ...b.point },
        ],
      });
    });
  });
  return edges;
}

/** 计算四个控制点的轴对齐包围盒。贝塞尔曲线位于控制点凸包内，因此包围盒可用于安全排除不相交段。 */
function box(c: Cubic) {
  return {
    x0: Math.min(c[0].x, c[1].x, c[2].x, c[3].x),
    x1: Math.max(c[0].x, c[1].x, c[2].x, c[3].x),
    y0: Math.min(c[0].y, c[1].y, c[2].y, c[3].y),
    y1: Math.max(c[0].y, c[1].y, c[2].y, c[3].y),
  };
}

/** 判断两段曲线的对应控制点是否均在 tol 距离内，用于识别同向重合曲线和删除重复边。 */
const equal = (a: Cubic, b: Cubic, tol: number) =>
  a.every((v, i) => dist(v, b[i]!) <= tol);

/** 判断三次曲线是否沿端点连线且控制点未越过端点，用于识别不同参数化但轨迹相同的直线重合边。 */
function straight(c: Cubic, tol: number): boolean {
  const d = sub(c[3], c[0]),
    l = Math.hypot(d.x, d.y);
  return (
    l > tol &&
    c.every(
      (v) =>
        Math.abs(cross(sub(v, c[0]), d)) <= tol * l &&
        dot(sub(v, c[0]), d) >= -tol * l &&
        dot(sub(v, c[3]), d) <= tol * l,
    )
  );
}

/** 运算预处理：收集 A/B 曲线、确定容差、查找自身及两两交点，并把交点参数记录到每条边的 cuts 中。 */
function prepare(a: BezierShape, b: BezierShape, options: Options) {
  const edges = [...collect(a, "A"), ...collect(b, "B")];
  const boxes = edges.map((e) => box(e.c));
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    magnitude = 1;
  for (const bounds of boxes) {
    minX = Math.min(minX, bounds.x0);
    minY = Math.min(minY, bounds.y0);
    maxX = Math.max(maxX, bounds.x1);
    maxY = Math.max(maxY, bounds.y1);
    magnitude = Math.max(
      magnitude,
      Math.abs(bounds.x0),
      Math.abs(bounds.x1),
      Math.abs(bounds.y0),
      Math.abs(bounds.y1),
    );
  }
  const scale = edges.length ? Math.max(maxX - minX, maxY - minY, 1e-6) : 1;
  const tol =
    options.tolerance ??
    Math.max(scale * 1e-8, magnitude * Number.EPSILON * 64);
  if (!Number.isFinite(tol) || tol <= 0)
    throw new RangeError("tolerance 必须为有限正数");
  const limit = options.maxIntersectionNodes ?? 1000000;
  if (!Number.isInteger(limit) || limit <= 0)
    throw new RangeError("maxIntersectionNodes 必须为正整数");
  let nodes = 0;
  const intersections: Intersection[] = [];
  /** 登记一对曲线的交点及双方参数，同时防止递归搜索重复登记同一交点。 */
  const hit = (e: Edge, f: Edge, t: number, u: number) => {
    /** 将靠近已知切分点的参数吸附到该参数，避免交点数值误差产生微小碎边。 */
    const snap = (edge: Edge, time: number) =>
      edge.cuts.find(
        (v) =>
          Math.abs(v - time) < 1e-5 &&
          dist(evaluateCubic(edge.c, v), evaluateCubic(edge.c, time)) <=
            tol * 2,
      ) ?? time;
    t = snap(e, t);
    u = snap(f, u);
    e.cuts.push(t);
    f.cuts.push(u);
    if (
      intersections.some(
        (h) =>
          h.a.owner === e.owner &&
          h.a.ring === e.ring &&
          h.a.curve === e.curve &&
          h.b.owner === f.owner &&
          h.b.ring === f.ring &&
          h.b.curve === f.curve &&
          Math.abs(h.a.time - t) < 1e-7 &&
          Math.abs(h.b.time - u) < 1e-7,
      )
    )
      return;
    /** 生成交点的来源地址：属于哪个图形、轮廓、曲线以及参数。 */
    const address = (v: Edge, time: number) => ({
      owner: v.owner,
      ring: v.ring,
      curve: v.curve,
      time,
    });
    intersections.push({
      point: mix(evaluateCubic(e.c, t), evaluateCubic(f.c, u), 0.5),
      a: address(e, t),
      b: address(f, u),
    });
  };
  /** 递归求两条子曲线交点。c/d 是当前子曲线，t/u 区间是它们在原曲线上的参数范围，depth 控制递归深度。 */
  const search = (
    e: Edge,
    f: Edge,
    c: Cubic,
    d: Cubic,
    t0: number,
    t1: number,
    u0: number,
    u1: number,
    depth: number,
  ) => {
    if (++nodes > limit)
      throw new Error("曲线求交超出搜索上限，请调整容差或拆分输入");
    const x = box(c),
      y = box(d);
    if (x.x1 < y.x0 || y.x1 < x.x0 || x.y1 < y.y0 || y.y1 < x.y0) return;
    const sx = Math.max(x.x1 - x.x0, x.y1 - x.y0),
      sy = Math.max(y.x1 - y.x0, y.y1 - y.y0);
    if (Math.max(sx, sy) <= tol * 0.5 || depth >= 80) {
      let t = (t0 + t1) / 2,
        u = (u0 + u1) / 2;
      for (let k = 0; k < 12; k++) {
        const delta = sub(evaluateCubic(e.c, t), evaluateCubic(f.c, u));
        const v = derivative(e.c, t),
          w = derivative(f.c, u),
          det = cross(v, w);
        if (Math.abs(det) < 1e-24) break;
        const nt = t - cross(delta, w) / det,
          nu = u - cross(delta, v) / det;
        if (nt < t0 || nt > t1 || nu < u0 || nu > u1) break;
        t = nt;
        u = nu;
      }
      if (dist(evaluateCubic(e.c, t), evaluateCubic(f.c, u)) <= tol)
        hit(e, f, t, u);
      return;
    }
    if (sx >= sy) {
      const [l, r] = splitCubic(c, 0.5),
        m = (t0 + t1) / 2;
      search(e, f, l, d, t0, m, u0, u1, depth + 1);
      search(e, f, r, d, m, t1, u0, u1, depth + 1);
    } else {
      const [l, r] = splitCubic(d, 0.5),
        m = (u0 + u1) / 2;
      search(e, f, c, l, t0, t1, u0, m, depth + 1);
      search(e, f, c, r, t0, t1, m, u1, depth + 1);
    }
  };
  // 单条三次曲线自交：消去 B(t)-B(u) 中的 t-u，求 t+u 和 tu。
  for (const e of edges) {
    const x = coefficients(e.c, "x"),
      y = coefficients(e.c, "y");
    const av = p(x[0], y[0]),
      bv = p(x[1], y[1]),
      cv = p(x[2], y[2]),
      det = cross(av, bv);
    if (Math.abs(det) > 1e-25) {
      const s = -cross(av, cv) / det;
      const q =
        s * s +
        (Math.abs(av.x) > Math.abs(av.y)
          ? (bv.x * s + cv.x) / av.x
          : (bv.y * s + cv.y) / av.y);
      const ts = quadratic(1, -s, q).sort((v, w) => v - w);
      if (ts.length === 2 && ts[0]! > 0 && ts[1]! < 1 && ts[1]! - ts[0]! > 1e-9)
        hit(e, e, ts[0]!, ts[1]!);
    }
  }
  for (let i = 0; i < edges.length; i++)
    for (let j = i + 1; j < edges.length; j++) {
      const e = edges[i]!,
        f = edges[j]!;
      // 在端点求根之前做宽阶段剔除，稀疏图形无需执行昂贵的曲线求交。
      const eb = boxes[i]!,
        fb = boxes[j]!;
      if (
        eb.x1 < fb.x0 - tol ||
        fb.x1 < eb.x0 - tol ||
        eb.y1 < fb.y0 - tol ||
        fb.y1 < eb.y0 - tol
      )
        continue;
      // 先插入端点接触及重合区间端点，避免对重合曲线进行无限递归。
      const et = [0, 1],
        ft = [0, 1];
      for (const t of [0, 1])
        for (const u of pointTimes(f.c, evaluateCubic(e.c, t), tol)) {
          hit(e, f, t, u);
          ft.push(u);
        }
      for (const u of [0, 1])
        for (const t of pointTimes(e.c, evaluateCubic(f.c, u), tol)) {
          hit(e, f, t, u);
          et.push(t);
        }
      const es = unique(et),
        fs = unique(ft);
      for (let k = 1; k < es.length; k++)
        for (let l = 1; l < fs.length; l++) {
          const t0 = es[k - 1]!,
            t1 = es[k]!,
            u0 = fs[l - 1]!,
            u1 = fs[l]!;
          const c = subCubic(e.c, t0, t1),
            d = subCubic(f.c, u0, u1);
          if (equal(c, d, tol) || equal(c, reverse(d), tol)) continue;
          if (
            straight(c, tol) &&
            straight(d, tol) &&
            Math.abs(cross(sub(c[3], c[0]), sub(d[3], d[0]))) <=
              tol * dist(c[0], c[3]) * dist(d[0], d[3])
          )
            continue;
          search(e, f, c, d, t0, t1, u0, u1, 0);
        }
    }
  return { edges, intersections, tol, scale };
}

/** 缓存一条曲线的多项式和 y 单调区间，供大量法线采样重复使用；缓存只属于本次运算。 */
function prepareRay(c: Cubic) {
  const x = coefficients(c, "x"),
    y = coefficients(c, "y"),
    bounds = box(c);
  const times = [0, ...extrema(c, "y").sort((a, b) => a - b), 1];
  const spans = times.slice(1).map((to, i) => ({
    from: times[i]!,
    to,
    y0: scalar(y, times[i]!),
    y1: scalar(y, to),
  }));
  return { x, y, bounds, spans };
}

/** Horner 法求三次多项式的标量值，不创建临时点或数组；用于高频射线求根。 */
function scalar(c: [number, number, number, number], t: number): number {
  return ((c[0] * t + c[1]) * t + c[2]) * t + c[3];
}

/** even-odd 射线判定：复用单调区间，先剔除包围盒，再用标量二分求曲线交点。 */
function contains(point: Point, edges: Edge[]): boolean {
  let inside = false;
  for (const edge of edges) {
    const ray = edge.ray ?? (edge.ray = prepareRay(edge.c));
    if (
      point.x >= ray.bounds.x1 ||
      point.y < ray.bounds.y0 ||
      point.y >= ray.bounds.y1
    )
      continue;
    for (const span of ray.spans) {
      const up = span.y0 > point.y;
      if (up === span.y1 > point.y) continue;
      if (point.x < ray.bounds.x0) {
        inside = !inside;
        continue;
      }
      let lo = span.from,
        hi = span.to;
      for (let j = 0; j < 48; j++) {
        const mid = (lo + hi) / 2;
        if (scalar(ray.y, mid) > point.y === up) lo = mid;
        else hi = mid;
      }
      if (scalar(ray.x, (lo + hi) / 2) > point.x) inside = !inside;
    }
  }
  return inside;
}

/** 对每条原曲线按 cuts 中的交点参数进行精确切分，返回可独立分类和拼接的最小贝塞尔边。 */
function atoms(edges: Edge[]): SplitEdge[] {
  return edges.flatMap((e) => {
    const ts = unique(e.cuts);
    return ts.slice(1).map((to, i) => ({
      owner: e.owner,
      ring: e.ring,
      curve: e.curve,
      from: ts[i]!,
      to,
      controls: subCubic(e.c, ts[i]!, to),
      location: "outside" as const,
    }));
  });
}

/** 供演示和调试使用：返回 A/B 之间去重后的交点，以及双方切分边的 inside/outside/boundary 分类。 */
export function inspectBezier(
  a: BezierShape,
  b: BezierShape,
  options: Options = {},
) {
  const data = prepare(a, b, options),
    pieces = atoms(data.edges);
  /** 用子曲线中点判定相对另一图形的位置；先检测是否在边界上，再做内外判定。 */
  const classify = (edge: SplitEdge): SplitEdge => {
    const others = data.edges.filter((e) => e.owner !== edge.owner),
      mid = evaluateCubic(edge.controls, 0.5);
    const boundary = others.some(
      (e) => pointTimes(e.c, mid, data.tol).length > 0,
    );
    return {
      ...edge,
      location: boundary
        ? "boundary"
        : contains(mid, others)
          ? "inside"
          : "outside",
    };
  };
  const crossHits = data.intersections.filter((h) => h.a.owner !== h.b.owner);
  const intersections = crossHits.filter(
    (h, i) =>
      !crossHits
        .slice(0, i)
        .some((v) => dist(v.point, h.point) <= data.tol * 4),
  );
  return {
    intersections,
    edgesA: pieces.filter((e) => e.owner === "A").map(classify),
    edgesB: pieces.filter((e) => e.owner === "B").map(classify),
  };
}

/** 二元布尔运算主入口。预处理求交后，比较每段曲线两侧填充状态、定向保留边，再追踪为闭合贝塞尔轮廓。 */
export function booleanBezier(
  a: BezierShape,
  b: BezierShape,
  op: Operation,
  options: Options = {},
): BezierShape {
  // 布尔真值表：x/y 分别表示某个采样点是否在 A/B 内，返回该点是否属于结果填充区域。
  const evaluate = {
    UNION: (x: boolean, y: boolean) => x || y,
    INTERSECT: (x: boolean, y: boolean) => x && y,
    SUBTRACT: (x: boolean, y: boolean) => x && !y,
    EXCLUDE: (x: boolean, y: boolean) => x !== y,
  }[op];
  if (!evaluate) throw new TypeError(`未知运算：${op}`);
  const { edges, tol, scale } = prepare(a, b, options),
    aa = edges.filter((e) => e.owner === "A"),
    bb = edges.filter((e) => e.owner === "B");
  const kept: Cubic[] = [];
  for (const atom of atoms(edges)) {
    const c = atom.controls;
    if (c.every((v) => dist(v, c[0]) <= tol)) continue;
    let v = derivative(c, 0.5);
    if (Math.hypot(v.x, v.y) < tol) v = sub(c[3], c[0]);
    const len = Math.hypot(v.x, v.y);
    if (!len) continue;
    const mid = evaluateCubic(c, 0.5);
    let decision = 0,
      previous = 0,
      stable = 0;
    // 缩小法线探针，避免把薄区域两侧采样到同一面；连续稳定后采用结果。
    for (let k = 0; k < 16; k++) {
      const step = Math.max(
        tol * 4,
        Math.min(scale * 1e-4, len * 0.01) / 2 ** k,
      );
      const n = mul(p(-v.y, v.x), step / len),
        l = add(mid, n),
        r = sub(mid, n);
      const left = evaluate(contains(l, aa), contains(l, bb)),
        right = evaluate(contains(r, aa), contains(r, bb));
      decision = left === right ? 0 : left ? 1 : -1;
      stable = decision === previous ? stable + 1 : 0;
      previous = decision;
      if (
        step <= tol * 4 ||
        (stable >= 3 && step <= Math.max(tol * 8, len * 1e-6))
      )
        break;
    }
    if (!decision) continue;
    const oriented = decision > 0 ? c : reverse(c);
    if (
      !kept.some(
        (d) =>
          equal(oriented, d, tol * 4) ||
          (straight(oriented, tol) &&
            straight(d, tol) &&
            dist(oriented[0], d[0]) <= tol * 4 &&
            dist(oriented[3], d[3]) <= tol * 4),
      )
    )
      kept.push(oriented);
  }
  // 合并交点的数值误差；仅平移端点及相邻控制点，保持端点切向。
  const vertices: Point[] = [];
  /** 将容差内的端点映射到同一顶点编号，消除两条曲线独立求交带来的坐标误差。 */
  const vertex = (q: Point) => {
    const found = vertices.findIndex((v) => dist(v, q) <= tol * 8);
    if (found >= 0) return found;
    vertices.push(q);
    return vertices.length - 1;
  };
  const graph = kept.map((c) => ({ c, from: vertex(c[0]), to: vertex(c[3]) }));
  const outgoing = vertices.map(() => [] as number[]),
    incoming = vertices.map(() => 0);
  graph.forEach((e, i) => {
    outgoing[e.from]!.push(i);
    incoming[e.to]!++;
  });
  for (let i = 0; i < vertices.length; i++)
    if (outgoing[i]!.length !== incoming[i])
      throw new Error(
        "数值精度导致边界不闭合，请调整 tolerance；未返回不完整结果",
      );
  /** 读取端点朝向曲线内部的切线。端点柄为零时，依次使用后续控制点或端点连线作为方向。 */
  const direction = (c: Cubic, start: boolean) => {
    const points = start
      ? [sub(c[1], c[0]), sub(c[2], c[0]), sub(c[3], c[0])]
      : [sub(c[2], c[3]), sub(c[1], c[3]), sub(c[0], c[3])];
    return points.find((v) => Math.hypot(v.x, v.y) > tol) ?? p(1, 0);
  };
  const tau = Math.PI * 2;
  const next = graph.map((e) => {
    const back = direction(e.c, false),
      angle = Math.atan2(back.y, back.x);
    return outgoing[e.to]!.slice().sort((i, j) => {
      /** 候选出边相对于反向入边的顺时针转角；最小转角对应同一填充面的下一条边。 */
      const turn = (index: number) => {
        const d = direction(graph[index]!.c, true);
        return (angle - Math.atan2(d.y, d.x) + tau) % tau;
      };
      return turn(i) - turn(j);
    })[0]!;
  });
  const counts = graph.map(() => 0);
  next.forEach((i) => {
    counts[i]!++;
  });
  if (counts.some((n) => n !== 1))
    throw new Error("相切或重合处拓扑不明确，请调整 tolerance");
  const used = new Set<number>(),
    result: BezierShape = [];
  for (let i = 0; i < graph.length; i++) {
    if (used.has(i)) continue;
    const loop: typeof graph = [];
    let current = i;
    do {
      if (used.has(current)) throw new Error("轮廓追踪未能闭合");
      used.add(current);
      loop.push(graph[current]!);
      current = next[current]!;
    } while (current !== i);
    const ring = loop.map((e, index) => {
      const prev = loop[(index + loop.length - 1) % loop.length]!;
      return {
        point: { ...vertices[e.from]! },
        handleIn: sub(prev.c[2], prev.c[3]),
        handleOut: sub(e.c[1], e.c[0]),
      };
    });
    if (ring.length) result.push(ring);
  }
  return result;
}

/** 将一个图形与空图形做并集，切分自交并提取有效闭合轮廓。填充规则为 even-odd。 */
export const normalizeBezier = (shape: BezierShape, options: Options = {}) =>
  booleanBezier(shape, [], "UNION", options);

/** 从左到右折叠多个图形。SUBTRACT 表示第一个减去其余全部；INTERSECT 遇到空图形也保留空集语义。 */
export function booleanBezierMany(
  shapes: BezierShape[],
  op: Operation,
  options: Options = {},
): BezierShape {
  if (!shapes.length) return [];
  return shapes
    .slice(1)
    .reduce(
      (acc, s) => booleanBezier(acc, s, op, options),
      normalizeBezier(shapes[0]!, options),
    );
}

/** 并集 A∪B：保留被 A 或 B 任一图形填充的区域；o 可设置求交容差和搜索上限。 */
export const union = (a: BezierShape, b: BezierShape, o?: Options) =>
  booleanBezier(a, b, "UNION", o);

/** 交集 A∩B：只保留同时被 A 和 B 填充的区域，无面积的点/线接触不形成输出轮廓。 */
export const intersect = (a: BezierShape, b: BezierShape, o?: Options) =>
  booleanBezier(a, b, "INTERSECT", o);

/** 差集 A−B：保留 A 中未被 B 填充的区域，可能产生孔洞；需要保留的 B 边界会反向。 */
export const subtract = (a: BezierShape, b: BezierShape, o?: Options) =>
  booleanBezier(a, b, "SUBTRACT", o);

/** 排除 A⊕B：保留只属于其中一个图形的区域，等价于并集减交集，直接使用 XOR 填充规则计算。 */
export const exclude = (a: BezierShape, b: BezierShape, o?: Options) =>
  booleanBezier(a, b, "EXCLUDE", o);

/** 一次累积运算记录：input 是上一步结果，operand 是本次加入的图形，result 会继续传给下一步。 */
export interface BooleanSequenceStep {
  operation: Operation;
  input: BezierShape;
  operand: BezierShape;
  result: BezierShape;
}

/**
 * 顺序计算多图形并保留中间结果。operations[i] 作用于“累计结果”和 shapes[i+1]。
 * 例如 [A,B,C] 和 ['UNION','SUBTRACT'] 表示 (A∪B)−C；绝不会改成 A∪(B−C)。
 * 空轮廓仍参与运算；返回值均为贝塞尔锚点组，不修改输入。
 */
export function booleanBezierSequence(
  shapes: BezierShape[],
  operations: Operation[],
  options: Options = {},
): {
  result: BezierShape;
  steps: BooleanSequenceStep[];
} {
  if (operations.length !== Math.max(0, shapes.length - 1)) {
    throw new RangeError("操作数量必须等于图形数量减一");
  }
  const steps: BooleanSequenceStep[] = [];
  let result = shapes.length ? normalizeBezier(shapes[0]!, options) : [];
  for (let i = 1; i < shapes.length; i++) {
    const operation = operations[i - 1]!,
      operand = shapes[i]!;
    try {
      const next = booleanBezier(result, operand, operation, options);
      steps.push({ operation, input: result, operand, result: next });
      result = next;
    } catch (error) {
      throw new Error(
        `第 ${i} 步运算失败：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
  return { result, steps };
}
