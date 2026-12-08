import { SequenceEngine, type EngineRequest } from './engine';
const engine = new SequenceEngine();
/** 仅在后台线程处理几何运算，UI 线程负责拖动、缩放和渲染；结果带版本号避免旧请求覆盖新状态。 */
self.onmessage = (event: MessageEvent<EngineRequest>) => {
    self.postMessage(engine.compute(event.data));
};
