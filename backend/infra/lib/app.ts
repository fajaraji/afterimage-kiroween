/**
 * Builds the one dev stack from CDK context (spec 06 task 8, AWS-9). It lives here instead of in `bin/` so the
 * tests can check that a missing budget email stops synthesis, and with it any `cdk deploy`.
 */
import type { App } from 'aws-cdk-lib';
import { AfterimageStack } from './afterimage-stack';
import { BUDGET_EMAIL_CONTEXT, BUDGET_USD_CONTEXT, parseBudgetEmail, parseBudgetUsd } from './budget';
import { FRONTEND_ORIGIN_CONTEXT } from './frontend-origin';
import { SITE_CERTIFICATE_ARN_CONTEXT, SITE_DOMAIN_CONTEXT, parseSiteDomain } from './site-domain';

/** Stack name and construct ID of the dev sandbox stack. */
export const STACK_ID = 'AfterimageDev';

export function defineAfterimageApp(app: App): AfterimageStack {
  const context = (key: string): unknown => app.node.tryGetContext(key);
  return new AfterimageStack(app, STACK_ID, {
    // The stack validates the origin itself (parseFrontendOrigin).
    frontendOrigin: context(FRONTEND_ORIGIN_CONTEXT) as string,
    siteDomain: parseSiteDomain(context(SITE_DOMAIN_CONTEXT), context(SITE_CERTIFICATE_ARN_CONTEXT)),
    budgetUsd: parseBudgetUsd(context(BUDGET_USD_CONTEXT)),
    budgetEmail: parseBudgetEmail(context(BUDGET_EMAIL_CONTEXT)),
    description: 'Afterimage dev sandbox: synthetic-only erase, scan and restore case API',
  });
}
