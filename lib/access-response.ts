// A resource read can also hide an inaccessible stage behind a 404.
// A write may instead deny just one operation on an otherwise valid card.
export function isAccessDenied(status?: number) {
  return status === 401 || status === 403 || status === 404;
}
