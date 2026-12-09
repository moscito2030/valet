import { toPbn } from '@valet/deal-viewer/play';
import { seats, type Board } from './model';

export type DealSheetAnalysis = { tricks: number[][]; par: { contracts: string[]; score: number } };
type WorkerReply = { id: number } & (
  | { result: DealSheetAnalysis; error?: undefined }
  | { error: string }
);

const vulnerability = { None: 0, All: 1, NS: 2, EW: 3 };

export function analyzeDealSheetBoard(worker: Worker, board: Board, signal: AbortSignal) {
  signal.throwIfAborted();
  const cards = toPbn(board.deal);

  return new Promise<DealSheetAnalysis>((resolve, reject) => {
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
    }
    function fail(reason: unknown) {
      cleanup();
      reject(reason);
    }
    function abort() {
      fail(signal.reason);
    }
    const analysisError = () => fail(new Error(`第 ${board.number} 副的雙夢家分析失敗`));
    const timer = setTimeout(
      () => fail(new Error(`第 ${board.number} 副的雙夢家分析逾時（60 秒）`)),
      60_000,
    );
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      if (data.id !== board.number) return;
      if (data.error !== undefined) {
        analysisError();
        return;
      }
      cleanup();
      resolve(data.result);
    };
    worker.onerror = () => fail(new Error('無法載入雙夢家分析引擎'));
    worker.onmessageerror = analysisError;
    try {
      worker.postMessage({
        type: 'table',
        id: board.number,
        cards,
        dealer: seats.indexOf(board.dealer),
        vulnerable: vulnerability[board.vulnerability],
      });
    } catch {
      analysisError();
    }
  });
}
