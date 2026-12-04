const hour = 60 * 60 * 1000;
const burstWindow = 10 * 1000;
const hourlyLimit = 120;
const burstLimit = 8;

export function reserveGitHubRequest(confirmed: number[], now: number) {
  const effectiveNow = Math.max(now, confirmed.at(-1) ?? now);
  const recent = confirmed.filter(time => time > effectiveNow - hour);
  const burst = recent.filter(time => time > effectiveNow - burstWindow);
  const nextHourly = recent.length >= hourlyLimit
    ? recent[recent.length - hourlyLimit] + hour
    : now;
  const nextBurst = burst.length >= burstLimit
    ? burst[burst.length - burstLimit] + burstWindow
    : now;
  const retryAfter = Math.max(nextHourly, nextBurst) - now;
  if (retryAfter > 0) return { retryAfter: Math.ceil(retryAfter / 1000) };
  return { reservations: [...recent, effectiveNow] };
}
