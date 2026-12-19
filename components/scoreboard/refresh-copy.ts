export function refreshButtonMark(autoRefresh: boolean, autoRefreshDisabled: boolean) {
  return autoRefresh && !autoRefreshDisabled ? 'live' : 'refresh';
}

export function refreshButtonLabel(refreshing: boolean, autoRefresh: boolean, autoRefreshDisabled: boolean) {
  if (refreshing) return '更新中';
  return autoRefresh && !autoRefreshDisabled ? '自動更新' : '手動更新';
}

export function refreshButtonHint(autoRefreshDisabled: boolean) {
  return autoRefreshDisabled
    ? '點一下更新成績。此賽事已禁用自動更新。'
    : '點一下更新成績，長按切換自動更新。';
}

export function standingsRefreshFooter(
  status: 'live' | 'review' | 'finished',
  autoRefresh: boolean,
  autoRefreshDisabled: boolean,
  seconds = 30,
) {
  if (status === 'finished') return '賽段已結束 · 成績已定案';
  const live = autoRefresh && !autoRefreshDisabled;
  const cadence = live ? `每 ${seconds} 秒自動更新` : '手動更新';
  if (status === 'review') return `成績覆核中 · 如有疑義請向裁判提出更正 · ${cadence}`;
  return live ? `成績${cadence}` : cadence;
}
