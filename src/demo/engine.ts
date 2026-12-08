import { booleanBezier, normalizeBezier, inspectBezier, type BezierShape, type Operation, type BooleanSequenceStep } from '../utils/bezier-bool';
/** revision 在点、柄或整体位置改变时递增；操作改变不需要改变几何 revision。 */
export interface EngineInput {
    id: number;
    revision: number;
    operation: Operation;
    shape: BezierShape;
}
export interface EngineRequest {
    version: number;
    inputs: EngineInput[];
    step: number;
    inspect: boolean;
}
export interface EngineResult {
    version: number;
    result: BezierShape;
    steps: BooleanSequenceStep[];
    analysis: ReturnType<typeof inspectBezier> | null;
    error: string;
    ms: number;
    recomputed: number;
}
/** 单个演示会话的运算缓存，不共享全局数据；仅从第一个变化的输入开始重算后缀。 */
export class SequenceEngine {
    private inputs: EngineInput[] = [];
    private steps: BooleanSequenceStep[] = [];
    private initial: BezierShape = [];
    private analysisStep: BooleanSequenceStep | undefined;
    private analysis: ReturnType<typeof inspectBezier> | null = null;
    /** 处理一个最新快照。删除尾部/切换观察步骤不重算几何；异常后清空缓存以保证下次完整恢复。 */
    compute(request: EngineRequest): EngineResult {
        const start = performance.now();
        let recomputed = 0;
        try {
            const inputs = request.inputs;
            let first = 0;
            while (first < inputs.length && first < this.inputs.length) {
                const a = inputs[first]!, b = this.inputs[first]!;
                if (a.id !== b.id || a.revision !== b.revision || (first > 0 && a.operation !== b.operation))
                    break;
                first++;
            }
            if (first === 0) {
                this.initial = inputs.length ? normalizeBezier(inputs[0]!.shape) : [];
                this.steps = [];
            }
            else
                this.steps.length = Math.min(this.steps.length, Math.max(0, first - 1));
            let result = this.steps.at(-1)?.result ?? this.initial;
            for (let i = Math.max(1, first); i < inputs.length; i++) {
                const operand = inputs[i]!.shape, operation = inputs[i]!.operation;
                const next = booleanBezier(result, operand, operation);
                this.steps.push({ input: result, operand, operation, result: next });
                result = next;
                recomputed++;
            }
            this.inputs = inputs.map(item => ({ ...item }));
            const step = this.steps[request.step];
            if (request.inspect && step && this.analysisStep !== step) {
                this.analysis = inspectBezier(step.input, step.operand);
                this.analysisStep = step;
            }
            return { version: request.version, result, steps: this.steps.slice(),
                analysis: request.inspect && step ? this.analysis : null, error: '', ms: performance.now() - start, recomputed };
        }
        catch (error) {
            this.inputs = [];
            this.steps = [];
            this.analysisStep = undefined;
            this.analysis = null;
            return { version: request.version, result: [], steps: [], analysis: null, error: error instanceof Error ? error.message : String(error), ms: performance.now() - start, recomputed };
        }
    }
}
