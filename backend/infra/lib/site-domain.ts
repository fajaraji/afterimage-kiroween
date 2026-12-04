/**
 * Optional custom domain for the CloudFront site (AWS-11). Both values are CDK context, never client input.
 * CloudFront reads viewer certificates only from ACM in us-east-1, whatever region the stack uses.
 */
export const SITE_DOMAIN_CONTEXT = 'afterimage:siteDomain';
export const SITE_CERTIFICATE_ARN_CONTEXT = 'afterimage:siteCertificateArn';

export interface SiteDomain {
  readonly domainName: string;
  readonly certificateArn: string;
}

const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const CERT_ARN = /^arn:aws:acm:us-east-1:\d{12}:certificate\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Returns undefined when neither value is set (default `*.cloudfront.net` address). Setting only one is an error,
 * so a half-configured domain can never synthesize. The domain must be one exact lowercase host name (no
 * wildcard, scheme or path) and the certificate an ACM ARN in us-east-1.
 */
export function parseSiteDomain(domain: unknown, certificateArn: unknown): SiteDomain | undefined {
  const unset = (v: unknown) => v === undefined || v === null || v === '';
  if (unset(domain) && unset(certificateArn)) return undefined;
  const fail = (why: string): never => {
    throw new Error(`Invalid custom domain: ${why}. Set both -c ${SITE_DOMAIN_CONTEXT}=host and -c ${SITE_CERTIFICATE_ARN_CONTEXT}=arn`);
  };
  if (unset(domain) || unset(certificateArn)) return fail('both the domain and the certificate ARN are required');
  if (typeof domain !== 'string' || !HOST.test(domain)) return fail('domain must be one lowercase host name such as www.example.com, with no wildcard, scheme or path');
  if (typeof certificateArn !== 'string' || !CERT_ARN.test(certificateArn)) return fail('certificate must be an ACM certificate ARN in us-east-1');
  return { domainName: domain, certificateArn };
}
