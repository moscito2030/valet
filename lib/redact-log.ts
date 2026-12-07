export function redactLogMessage(message: string) {
  return message
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, '[redacted]')
    .replace(/\b(?:host(?:addr)?|dbname|password|sslmode)\s*=.*/gis, '[redacted]')
    .replace(/\b(?:Bearer\s+|["']?(?:token(?:_?hash)?|password)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, '[redacted]')
    .replace(/[a-f0-9]{64}/gi, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
}
