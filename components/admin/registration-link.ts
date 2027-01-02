// Pass a newly issued QR across the client navigation, never through the URL or browser storage.
export type RegistrationLink = { id: string; path: string; issueVersion: number };

let pending: RegistrationLink | undefined;

export function rememberRegistrationLink(link: RegistrationLink) {
  pending = link;
}

export function takeRegistrationLink(id: string | null) {
  const link = pending;
  pending = undefined;
  if (link?.id === id) return link;
}
