export function isWriteConflict(error: unknown) {
  const response = error as { status?: number; code?: string };
  return response.status === 409 && response.code !== 'review-publication-required' &&
    response.code !== 'board-number-confirmation-required';
}

// Never replay the action. Only announce a successful reload after it completes.
export async function reportWriteError(
  error: unknown,
  reload: (signal: AbortSignal) => Promise<unknown>,
  show: (message: string) => void,
  tableEdit = false,
) {
  if (!isWriteConflict(error)) {
    show((error as Error).message);
    return;
  }
  await reloadWriteConflict(reload, show, tableEdit);
}

export type ConflictState = 'loading' | 'reloaded' | 'failed';

export async function reloadWriteConflict(
  reload: (signal: AbortSignal) => Promise<unknown>,
  show: (message: string, state: ConflictState) => void,
  tableEdit = false,
) {
  const reason = tableEdit ? '賽段版本已更新' : '賽事已有新進度';
  show(`${reason}，正在重新載入最新資料…`, 'loading');
  try {
    await reload(AbortSignal.timeout(15000));
    show(`${reason}，已重新載入最新資料，請確認後再操作。`, 'reloaded');
  } catch {
    show(`${reason}，重新載入失敗。請重新載入並確認最新資料後再操作。`, 'failed');
  }
}
