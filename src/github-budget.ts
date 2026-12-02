/// <reference types="@cloudflare/workers-types" />

import { DurableObject } from 'cloudflare:workers';
import { reserveGitHubRequest } from '../server/github-budget.ts';

export class GitHubRequestBudget extends DurableObject {
  reserve(): number | null {
    return this.ctx.storage.transactionSync(() => {
      const reservations = this.ctx.storage.kv.get<number[]>('reservations') ?? [];
      const result = reserveGitHubRequest(reservations, Date.now());
      if (result.retryAfter !== undefined) return result.retryAfter;
      this.ctx.storage.kv.put('reservations', result.reservations);
      return null;
    });
  }
}
