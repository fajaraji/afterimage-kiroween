/**
 * Afterimage dev stack (spec 06 task 3; AWS-1, AWS-4, AWS-6, AWS-9). Synthetic data only.
 *
 * Synthesized locally, never deployed without the owner's explicit approval and a reviewed `cdk diff`.
 * The stack sets no `env`, so `cdk synth` needs no account, region, credentials or context lookups.
 *
 * Roles (see infra/README.md for the review table):
 * - CreateCaseRole (POST /cases): writer that seeds the primary record, export and snapshot and writes case state.
 *   It can read only the active-case lease item of the Cases table (task 7), not any case's state.
 * - GetCaseRole (GET /cases/{id}): reads stored case state only.
 * - CommandsRole (POST /cases/{id}/commands): the only writer of erasures and restores. It never reads
 *   customer stores with its own credentials: it assumes VerifierRole for every evidence read.
 * - VerifierRole: read-only evidence role, assumable only by CommandsRole. It cannot write anything.
 * - ReplicaRole (stream Lambda): reads the customers stream and writes only the analytics replica, with
 *   conditional PutItem only.
 *
 * Cost alarm (task 8): one notification-only AWS Budgets cost budget for the whole account, emailed to the
 * address passed with `-c afterimage:budgetEmail=...`. The stack cannot be built without it.
 *
 * Frontend hosting (task 10.1, AWS-11): one CloudFront distribution serves the Next.js static export from a
 * private site bucket through origin access control, and sends `/cases` and `/cases/*` on the same address to
 * the HTTP API. The distribution depends on the API, never the other way round: CORS and `FRONTEND_ORIGIN`
 * keep coming from `afterimage:frontendOrigin`, which a second deploy sets to the `SiteUrl` output.
 */
import { Annotations, CfnOutput, Duration, Fn, RemovalPolicy, Stack, Tags, type StackProps } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import { join } from 'node:path';
import { BUDGET_EMAIL_CONTEXT, BUDGET_NOTIFICATIONS, isReservedEmailDomain, parseBudgetEmail, parseBudgetUsd } from './budget';
import { parseFrontendOrigin } from './frontend-origin';
import { parseSiteDomain, type SiteDomain } from './site-domain';
import { backendRoot, lambdaEntry } from './paths';

/** Attribute that holds the DynamoDB TTL (epoch seconds) on every case item. */
export const TTL_ATTRIBUTE = 'expiresAt';

/**
 * Default stage limits for a single-visitor demo: 10 requests per second, bursts of 10.
 * HTTP API throttling is best-effort, so the stage can pass more requests at once than the burst. The
 * account's Lambda concurrency limit is 10, shared by the four functions, so above about 10 concurrent
 * requests most answers are 503 from Lambda throttling, not 429 (spec 06 task 9; probes in `infra/README.md`).
 */
export const API_THROTTLE = { rateLimit: 10, burstLimit: 10 } as const;

/**
 * Default global cap on active cases (spec 06 task 7, AWS-7), passed to the create-case function as
 * `MAX_ACTIVE_CASES`. Same value as `DEFAULT_MAX_ACTIVE_CASES` in `packages/contracts/src/limits.ts`;
 * 1 to 2000 (`MAX_ACTIVE_CASES_LIMIT`) is accepted.
 */
export const MAX_ACTIVE_CASES = 100;
const MAX_ACTIVE_CASES_LIMIT = 2000;

/** Partition key of the one active-case lease item on the Cases table (`packages/aws-adapters/src/active-cases.ts`). */
const ACTIVE_CASES_PARTITION = 'ACTIVE_CASES';

/**
 * esbuild options for every function. `@aws-sdk/*` stays out of the bundle: the Node.js 22 runtime
 * ships AWS SDK v3, so `packages/aws-adapters` runs against the runtime's SDK version, not the one
 * pinned in the workspace.
 */
export const LAMBDA_BUNDLING: Readonly<nodejs.BundlingOptions> = Object.freeze({
  minify: true,
  sourceMap: false,
  target: 'node22',
  externalModules: Object.freeze(['@aws-sdk/*']) as string[],
});

/** Object key layout. Every key is derived on the server from the case ID. */
const EXPORT_KEYS = 'cases/*/exports/*';
const SNAPSHOT_KEYS = 'cases/*/snapshots/*';
const CASE_KEYS = 'cases/*';

export interface AfterimageStackProps extends StackProps {
  /** The one exact frontend origin allowed by CORS, e.g. `https://site.afterimage.example`. */
  readonly frontendOrigin: string;
  /** Global cap on active cases, 1 to 2000. Default `MAX_ACTIVE_CASES`. */
  readonly maxActiveCases?: number;
  /**
   * Optional custom domain for the distribution. When set, `frontendOrigin` must be exactly `https://<domainName>`
   * so CORS and `FRONTEND_ORIGIN` match the address visitors use. The certificate is an existing ACM certificate in
   * us-east-1 (CloudFront requirement); the stack never requests one and never touches DNS.
   */
  readonly siteDomain?: SiteDomain;
  /** Monthly cost budget in USD, above 0 and at most 100 (`afterimage:budgetUsd` in cdk.json). */
  readonly budgetUsd: number;
  /** The one address that receives budget alerts (`-c afterimage:budgetEmail=...`). Required: no stack without a budget alarm. */
  readonly budgetEmail: string;
}

const allow = (sid: string, actions: string[], resources: string[], conditions?: Record<string, unknown>) =>
  new iam.PolicyStatement({ sid, effect: iam.Effect.ALLOW, actions, resources, conditions });

export class AfterimageStack extends Stack {
  constructor(scope: Construct, id: string, props: AfterimageStackProps) {
    super(scope, id, props);
    const frontendOrigin = parseFrontendOrigin(props.frontendOrigin);
    const siteDomain = props.siteDomain && parseSiteDomain(props.siteDomain.domainName, props.siteDomain.certificateArn);
    if (siteDomain && frontendOrigin !== `https://${siteDomain.domainName}`) {
      throw new Error(`With a custom domain, afterimage:frontendOrigin must be exactly https://${siteDomain.domainName}`);
    }
    const budgetUsd = parseBudgetUsd(props.budgetUsd);
    const budgetEmail = parseBudgetEmail(props.budgetEmail);
    const maxActiveCases = props.maxActiveCases ?? MAX_ACTIVE_CASES;
    if (!Number.isSafeInteger(maxActiveCases) || maxActiveCases < 1 || maxActiveCases > MAX_ACTIVE_CASES_LIMIT) {
      throw new Error(`maxActiveCases must be a whole number from 1 to ${MAX_ACTIVE_CASES_LIMIT}`);
    }
    Tags.of(this).add('project', 'afterimage');
    Tags.of(this).add('data', 'synthetic');

    // ---- Stores -------------------------------------------------------------------------------
    // Synthetic, TTL-bound data only, so the tables are removed with the stack.
    const table = (tableId: string, stream?: dynamodb.StreamViewType) =>
      new dynamodb.Table(this, tableId, {
        partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        timeToLiveAttribute: TTL_ATTRIBUTE,
        stream,
        removalPolicy: RemovalPolicy.DESTROY,
      });
    /** primary store: pk `CASE#{caseId}`, sk `SUBJECT#{subjectId}`. */
    const customers = table('Customers', dynamodb.StreamViewType.NEW_AND_OLD_IMAGES);
    /** analytics store: same keys, filled only by the replica Lambda from the customers stream. */
    const analytics = table('CustomerAnalytics');
    /** case state, revision, events, command log and restore journal. */
    const cases = table('Cases');

    // export and backup stores. Versioning keeps snapshot versions readable by VersionId.
    // RETAIN: CloudFormation cannot delete a non-empty versioned bucket, and autoDeleteObjects would add a
    // custom-resource Lambda with wildcard S3 actions. The lifecycle rules drain leftover objects instead.
    const bucket = new s3.Bucket(this, 'CaseObjects', {
      versioned: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          id: 'ExpireCaseObjects',
          prefix: 'cases/',
          expiration: Duration.days(1),
          noncurrentVersionExpiration: Duration.days(1),
          abortIncompleteMultipartUploadAfter: Duration.days(1),
        },
        { id: 'RemoveExpiredDeleteMarkers', prefix: 'cases/', expiredObjectDeleteMarker: true },
      ],
    });

    // ---- Roles --------------------------------------------------------------------------------
    const lambdaRole = (roleId: string, description: string) =>
      new iam.Role(this, roleId, { assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'), description });

    const createRole = lambdaRole('CreateCaseRole', 'POST /cases: seeds one synthetic case');
    createRole.addToPolicy(allow('SeedPrimaryRecord', ['dynamodb:PutItem'], [customers.tableArn]));
    // PutItem only: the case-state store and the active-case cap never send UpdateItem (task 8.3 removed it).
    createRole.addToPolicy(allow('WriteNewCaseState', ['dynamodb:PutItem'], [cases.tableArn]));
    // Task 7: the active-case cap reads its one lease item before a claim. The condition limits the read to
    // that item's partition, so this role still cannot read any case's state.
    createRole.addToPolicy(
      allow('ReadActiveCaseLeases', ['dynamodb:GetItem'], [cases.tableArn], {
        'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': [ACTIVE_CASES_PARTITION] },
      }),
    );
    createRole.addToPolicy(
      allow('SeedExportAndSnapshot', ['s3:PutObject'], [bucket.arnForObjects(EXPORT_KEYS), bucket.arnForObjects(SNAPSHOT_KEYS)]),
    );

    const getRole = lambdaRole('GetCaseRole', 'GET /cases/{id}: reads stored case state only');
    getRole.addToPolicy(allow('ReadCaseState', ['dynamodb:GetItem'], [cases.tableArn]));

    const commandsRole = lambdaRole('CommandsRole', 'POST /cases/{id}/commands: erasures, restores and case state');
    // Consistent GetItem and conditional PutItem only; no UpdateItem (task 8.3 removed it).
    commandsRole.addToPolicy(allow('ReadWriteCaseState', ['dynamodb:GetItem', 'dynamodb:PutItem'], [cases.tableArn]));
    commandsRole.addToPolicy(allow('ErasePrimaryAndImportRestore', ['dynamodb:DeleteItem', 'dynamodb:PutItem'], [customers.tableArn]));
    commandsRole.addToPolicy(allow('EraseAnalyticsCopy', ['dynamodb:DeleteItem'], [analytics.tableArn]));
    commandsRole.addToPolicy(allow('EraseExportCopy', ['s3:DeleteObject', 's3:DeleteObjectVersion'], [bucket.arnForObjects(EXPORT_KEYS)]));
    commandsRole.addToPolicy(
      allow('ImportOrEraseSnapshotVersion', ['s3:GetObjectVersion', 's3:DeleteObjectVersion'], [bucket.arnForObjects(SNAPSHOT_KEYS)]),
    );

    const verifierRole = new iam.Role(this, 'VerifierRole', {
      assumedBy: new iam.ArnPrincipal(commandsRole.roleArn),
      description: 'Read-only evidence reads for the four stores; assumed by the commands Lambda',
      maxSessionDuration: Duration.hours(1),
    });
    verifierRole.addToPolicy(allow('ReadPrimaryAndReplica', ['dynamodb:GetItem'], [customers.tableArn, analytics.tableArn]));
    verifierRole.addToPolicy(allow('ReadCaseObjects', ['s3:GetObject', 's3:GetObjectVersion'], [bucket.arnForObjects(CASE_KEYS)]));
    // ListBucket makes S3 answer 404 (not 403) for a missing key, so an absent copy can be read as absent.
    // ListBucketVersions lets the verifier name versions that a delete marker hides.
    verifierRole.addToPolicy(
      allow('ListCaseObjectVersions', ['s3:ListBucket', 's3:ListBucketVersions'], [bucket.bucketArn], {
        StringLike: { 's3:prefix': CASE_KEYS },
      }),
    );
    commandsRole.addToPolicy(allow('AssumeVerifierRole', ['sts:AssumeRole'], [verifierRole.roleArn]));

    const replicaRole = lambdaRole('ReplicaRole', 'Customers stream to analytics replica');
    replicaRole.addToPolicy(
      allow('ReadPrimaryStream', ['dynamodb:DescribeStream', 'dynamodb:GetRecords', 'dynamodb:GetShardIterator'], [customers.tableStreamArn!]),
    );
    replicaRole.addToPolicy(allow('ListPrimaryStreams', ['dynamodb:ListStreams'], [`${customers.tableArn}/stream/*`]));
    // Every change, REMOVE included, is one conditional PutItem (a REMOVE writes a tombstone that keeps the
    // sequence guard), so the replica needs no DeleteItem (spec 06 task 6, packages/aws-adapters/src/replica.ts).
    replicaRole.addToPolicy(allow('ApplyToReplica', ['dynamodb:PutItem'], [analytics.tableArn]));

    // ---- Functions ----------------------------------------------------------------------------
    const root = backendRoot();
    const fn = (fnId: string, entry: string, role: iam.Role, environment: Record<string, string>, timeout: Duration) => {
      const logGroup = new logs.LogGroup(this, `${fnId}Logs`, {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: RemovalPolicy.DESTROY,
      });
      role.addToPolicy(allow('WriteOwnLogs', ['logs:CreateLogStream', 'logs:PutLogEvents'], [logGroup.logGroupArn]));
      return new nodejs.NodejsFunction(this, `${fnId}Function`, {
        entry: lambdaEntry(entry),
        handler: 'handler',
        projectRoot: root,
        depsLockFilePath: join(root, 'package-lock.json'),
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: 256,
        timeout,
        role,
        logGroup,
        environment,
        bundling: { ...LAMBDA_BUNDLING, externalModules: [...(LAMBDA_BUNDLING.externalModules ?? [])] },
      });
    };

    const apiTimeout = Duration.seconds(10);
    // FRONTEND_ORIGIN: the same exact origin as the CORS configuration below. The shared handler answers 403
    // ORIGIN_NOT_ALLOWED for a request from another origin, as the local shell does (spec 06 task 8.2).
    const createFn = fn('CreateCase', 'create-case.ts', createRole, {
      FRONTEND_ORIGIN: frontendOrigin,
      CASES_TABLE: cases.tableName,
      CUSTOMERS_TABLE: customers.tableName,
      BUCKET_NAME: bucket.bucketName,
      MAX_ACTIVE_CASES: String(maxActiveCases),
    }, apiTimeout);
    const getFn = fn('GetCase', 'get-case.ts', getRole, { FRONTEND_ORIGIN: frontendOrigin, CASES_TABLE: cases.tableName }, apiTimeout);
    const commandsFn = fn('Commands', 'post-command.ts', commandsRole, {
      FRONTEND_ORIGIN: frontendOrigin,
      CASES_TABLE: cases.tableName,
      CUSTOMERS_TABLE: customers.tableName,
      ANALYTICS_TABLE: analytics.tableName,
      BUCKET_NAME: bucket.bucketName,
      VERIFIER_ROLE_ARN: verifierRole.roleArn,
    }, apiTimeout);
    const replicaFn = fn('Replica', 'replica.ts', replicaRole, { ANALYTICS_TABLE: analytics.tableName }, Duration.seconds(30));

    // Explicit mapping (not DynamoEventSource) so no grant helper adds permissions behind the review table.
    // The replica returns the first failed record in `batchItemFailures`, so Lambda retries from it in order.
    // maxRecordAge stays at 1 hour, no longer than the replica's item TTL: a tombstone written for a REMOVE
    // outlives every older record that could still be redelivered.
    new lambda.EventSourceMapping(this, 'ReplicaStreamMapping', {
      target: replicaFn,
      eventSourceArn: customers.tableStreamArn!,
      startingPosition: lambda.StartingPosition.TRIM_HORIZON,
      batchSize: 10,
      retryAttempts: 2,
      bisectBatchOnError: true,
      maxRecordAge: Duration.hours(1),
      reportBatchItemFailures: true,
    });

    // ---- HTTP API -----------------------------------------------------------------------------
    // API Gateway answers preflight and adds these CORS headers to integration responses.
    const api = new apigwv2.HttpApi(this, 'CaseApi', {
      description: 'Afterimage case API (synthetic data only)',
      createDefaultStage: false,
      corsPreflight: {
        allowOrigins: [frontendOrigin],
        allowMethods: [apigwv2.CorsHttpMethod.GET, apigwv2.CorsHttpMethod.POST, apigwv2.CorsHttpMethod.OPTIONS],
        allowHeaders: ['Content-Type'],
        allowCredentials: true,
        maxAge: Duration.minutes(10),
      },
    });
    // No access logging: the default formats record the caller's IP address (AWS-3).
    const stage = new apigwv2.HttpStage(this, 'DefaultStage', {
      httpApi: api,
      stageName: '$default',
      autoDeploy: true,
      throttle: API_THROTTLE,
    });
    api.addRoutes({ path: '/cases', methods: [apigwv2.HttpMethod.POST], integration: new HttpLambdaIntegration('CreateCaseIntegration', createFn) });
    api.addRoutes({ path: '/cases/{id}', methods: [apigwv2.HttpMethod.GET], integration: new HttpLambdaIntegration('GetCaseIntegration', getFn) });
    api.addRoutes({
      path: '/cases/{id}/commands',
      methods: [apigwv2.HttpMethod.POST],
      integration: new HttpLambdaIntegration('CommandsIntegration', commandsFn),
    });

    new CfnOutput(this, 'ApiUrl', { value: stage.url, description: 'Set NEXT_PUBLIC_AFTERIMAGE_API_BASE to this URL (no trailing slash)' });

    // ---- Frontend hosting (task 10.1, AWS-11) -------------------------------------------------
    // Holds the Next.js static export `out/`, uploaded by hand after approval (infra/README.md). No
    // BucketDeployment and no autoDeleteObjects: both add a custom-resource Lambda. RETAIN for the same reason.
    const siteBucket = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    // HTTPS only to API Gateway. The $default stage has no path prefix, so `/cases...` maps one to one.
    const apiOrigin = new origins.HttpOrigin(Fn.select(2, Fn.split('/', api.apiEndpoint)), {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
      originSslProtocols: [cloudfront.OriginSslPolicy.TLS_V1_2],
    });
    // Only what the handlers read. No viewer Host (API Gateway needs its own host name), no cookies, no query strings.
    const apiRequestPolicy = new cloudfront.OriginRequestPolicy(this, 'ApiOriginRequestPolicy', {
      comment: 'Afterimage case API: Origin and Content-Type only',
      headerBehavior: cloudfront.OriginRequestHeaderBehavior.allowList('Origin', 'Content-Type'),
      cookieBehavior: cloudfront.OriginRequestCookieBehavior.none(),
      queryStringBehavior: cloudfront.OriginRequestQueryStringBehavior.none(),
    });
    const apiBehavior: cloudfront.BehaviorOptions = {
      origin: apiOrigin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: apiRequestPolicy,
    };
    // No access logs of any kind: standard and real-time logs hold viewer IP addresses (AWS-3). No custom error
    // responses: they apply to every behavior and would replace the API's JSON 403 and 404 bodies. Default
    // *.cloudfront.net domain and certificate: no alias, ACM certificate, Route 53 or WAF.
    // The OAC origin adds one statement to the site bucket policy: s3:GetObject for cloudfront.amazonaws.com
    // with AWS:SourceArn equal to this distribution (pinned by the stack tests).
    const distribution = new cloudfront.Distribution(this, 'SiteDistribution', {
      comment: 'Afterimage site and case API (synthetic data only)',
      defaultRootObject: 'index.html',
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
      },
      additionalBehaviors: { '/cases': apiBehavior, '/cases/*': apiBehavior },
      // Optional custom domain: alias plus an imported us-east-1 ACM certificate. DNS stays outside the stack.
      ...(siteDomain && {
        domainNames: [siteDomain.domainName],
        certificate: acm.Certificate.fromCertificateArn(this, 'SiteCertificate', siteDomain.certificateArn),
        minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      }),
    });

    new CfnOutput(this, 'SiteUrl', {
      value: siteDomain ? `https://${siteDomain.domainName}` : `https://${distribution.distributionDomainName}`,
      description: 'Judge URL. Build the frontend with NEXT_PUBLIC_AFTERIMAGE_API_BASE set to it, then deploy again with -c afterimage:frontendOrigin=<SiteUrl>',
    });
    new CfnOutput(this, 'SiteBucketName', { value: siteBucket.bucketName, description: 'Upload target for the frontend out/ folder' });
    new CfnOutput(this, 'SiteDistributionId', { value: distribution.distributionId, description: 'For the CloudFront invalidation after an upload' });

    // ---- Cost alarm (task 8, AWS-9) -----------------------------------------------------------
    // Notification only: no budget action and no SNS topic, so it can never change IAM or stop resources.
    // No cost filter: scoping to this stack needs cost allocation tags activated for the account, so the
    // budget tracks all cost of the account it is deployed to. No BudgetName: notification changes replace
    // the budget, and a fixed name would make that replacement fail on a duplicate name.
    const budget = new budgets.CfnBudget(this, 'MonthlyCostBudget', {
      budget: {
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: budgetUsd, unit: 'USD' },
        // Credits (for example hackathon credits) would otherwise offset the cost and keep every alert silent.
        costTypes: { includeCredit: false },
      },
      notificationsWithSubscribers: BUDGET_NOTIFICATIONS.map(({ notificationType, threshold }) => ({
        notification: { notificationType, comparisonOperator: 'GREATER_THAN', threshold, thresholdType: 'PERCENTAGE' },
        subscribers: [{ subscriptionType: 'EMAIL', address: budgetEmail }],
      })),
    });
    if (isReservedEmailDomain(budgetEmail)) {
      Annotations.of(budget).addWarningV2(
        'afterimage:budgetEmailReserved',
        `Budget alerts go to a reserved example domain that receives no mail. Pass a real address with -c ${BUDGET_EMAIL_CONTEXT}=... before any deploy.`,
      );
    }
    new CfnOutput(this, 'BudgetName', { value: budget.ref, description: 'Name AWS Budgets gave the monthly cost alarm' });
  }
}
