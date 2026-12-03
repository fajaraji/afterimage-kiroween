/**
 * Budget alarm settings (spec 06 task 8, AWS-9). The amount comes from `afterimage:budgetUsd` in cdk.json and can
 * be overridden with `-c`. The alert address comes only from `-c afterimage:budgetEmail=...` at synth or deploy
 * time and is never committed.
 */

/** CDK context key for the monthly budget amount in USD. */
export const BUDGET_USD_CONTEXT = 'afterimage:budgetUsd';
/** CDK context key for the one email address that receives budget alerts. */
export const BUDGET_EMAIL_CONTEXT = 'afterimage:budgetEmail';

/** Highest monthly amount accepted. The synthetic demo should cost far less; a typo such as 500 should fail. */
export const MAX_BUDGET_USD = 100;

export interface BudgetNotification {
  readonly notificationType: 'ACTUAL' | 'FORECASTED';
  /** Percentage of the budget amount; the alert fires when cost goes above it. */
  readonly threshold: number;
}

/** Alerts on the monthly cost budget, each sent to the one email subscriber. */
export const BUDGET_NOTIFICATIONS: readonly BudgetNotification[] = Object.freeze([
  Object.freeze({ notificationType: 'ACTUAL', threshold: 80 } as const),
  Object.freeze({ notificationType: 'ACTUAL', threshold: 100 } as const),
  Object.freeze({ notificationType: 'FORECASTED', threshold: 100 } as const),
]);

/** A plain decimal with at most two decimal places and no sign, exponent, padding or leading zero. */
const AMOUNT = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/;

/** Accepts a number (cdk.json) or a numeric string (`-c` values arrive as strings), above 0 and at most 100. */
export function parseBudgetUsd(value: unknown): number {
  const fail = (why: string): never => {
    throw new Error(`Invalid budget amount ${JSON.stringify(value)}: ${why}. Set ${BUDGET_USD_CONTEXT} in cdk.json or pass -c ${BUDGET_USD_CONTEXT}=5`);
  };
  if (value === undefined || value === null || value === '') return fail('missing');
  if (typeof value !== 'number' && typeof value !== 'string') return fail('must be a number of US dollars');
  const text = String(value);
  if (!AMOUNT.test(text)) return fail('must be a plain decimal with at most 2 decimal places');
  const amount = Number(text);
  if (!(amount > 0) || amount > MAX_BUDGET_USD) return fail(`must be above 0 and at most ${MAX_BUDGET_USD}`);
  return amount;
}

const LOCAL_PART = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const TOP_LEVEL = /^(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{1,59})$/;

/**
 * Accepts exactly one plain address `local@host.tld`: no display name, quotes, spaces, line breaks or lists.
 * The error never repeats the value, so a mistyped address does not end up in CI logs.
 */
export function parseBudgetEmail(value: unknown): string {
  const fail = (why: string): never => {
    throw new Error(
      `Invalid budget alert email: ${why}. Pass -c ${BUDGET_EMAIL_CONTEXT}=<your address> (tests and offline synth use owner@example.com)`,
    );
  };
  if (value === undefined || value === null || value === '') return fail('missing');
  if (typeof value !== 'string') return fail('must be a string');
  if (value.length > 254) return fail('longer than 254 characters');
  const at = value.indexOf('@');
  if (at < 1 || at !== value.lastIndexOf('@')) return fail('must be one address with exactly one @');
  const local = value.slice(0, at);
  const labels = value.slice(at + 1).split('.');
  if (local.length > 64 || !LOCAL_PART.test(local)) return fail('the part before @ is not a plain address');
  if (labels.length < 2 || !labels.every((l) => DOMAIN_LABEL.test(l)) || !TOP_LEVEL.test(labels[labels.length - 1]!)) {
    return fail('the part after @ is not a host name');
  }
  return value;
}

/** Second-level domains and top-level names reserved for examples and tests (RFC 2606, RFC 6761). */
const RESERVED_DOMAINS = ['example.com', 'example.net', 'example.org'];
const RESERVED_TOP_LEVEL = ['example', 'test', 'invalid', 'localhost'];

/** True when mail to this address can never be delivered, e.g. the fictional `owner@example.com`. */
export function isReservedEmailDomain(email: string): boolean {
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  const topLevel = domain.slice(domain.lastIndexOf('.') + 1);
  return RESERVED_TOP_LEVEL.includes(topLevel) || RESERVED_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}
