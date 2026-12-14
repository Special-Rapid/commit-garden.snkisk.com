const hour = 60 * 60 * 1000;
const burstWindow = 10 * 1000;
const hourlyLimit = 120;
const burstLimit = 8;

export function reserveGitHubRequest(confirmed: number[], now: number) {
  const effectiveNow = Math.max(now, confirmed.at(-1) ?? now);
  const recent = confirmed.filter(time => time > effectiveNow - hour);
  const burst = recent.filter(time => time > effectiveNow - burstWindow);
  const hourlyBoundary = recent.at(-hourlyLimit);
  const burstBoundary = burst.at(-burstLimit);
  const nextHourly = hourlyBoundary === undefined ? now : hourlyBoundary + hour;
  const nextBurst = burstBoundary === undefined ? now : burstBoundary + burstWindow;
  const retryAfter = Math.max(nextHourly, nextBurst) - now;
  if (retryAfter > 0) return { retryAfter: Math.ceil(retryAfter / 1000) };
  return { reservations: [...recent, effectiveNow] };
}
