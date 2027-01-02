export function ClubFooterLinks({
  eventId,
  showManual = true,
}: {
  eventId: string | undefined;
  showManual?: boolean;
}) {
  return (
    <nav className="club-footer-links" aria-label="收分參考工具">
      <a
        href={eventId === undefined ? undefined : `/?event=${encodeURIComponent(eventId)}&view=standings`}
        target="_blank"
        rel="noopener noreferrer"
      >
        公開記分板<span aria-hidden>{'↗\uFE0E'}</span>
      </a>
      {showManual && (
        <a href="/manual/players.html" target="_blank" rel="noopener noreferrer">
          收分操作手冊<span aria-hidden>{'↗\uFE0E'}</span>
        </a>
      )}
    </nav>
  );
}
