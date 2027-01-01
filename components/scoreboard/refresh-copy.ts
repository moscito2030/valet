export function refreshButtonLabel(refreshing: boolean, autoRefresh: boolean, autoRefreshDisabled: boolean) {
  if (refreshing) return '更新中';
  return autoRefresh && !autoRefreshDisabled ? '自動更新' : '更新';
}
