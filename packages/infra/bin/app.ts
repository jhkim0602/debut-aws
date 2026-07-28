#!/usr/bin/env node
import "source-map-support/register";
import * as cdk from "aws-cdk-lib";
import { AwsSolutionsChecks } from "cdk-nag";
import { WalkingSkeletonStack } from "../lib/walking-skeleton-stack.js";
import { NetworkStack } from "../lib/stacks/network-stack.js";
import { SecurityStack } from "../lib/stacks/security-stack.js";
import { DataStack } from "../lib/stacks/data-stack.js";
import { StorageStack } from "../lib/stacks/storage-stack.js";
import { ComputeStack } from "../lib/stacks/compute-stack.js";
import { EdgeStack } from "../lib/stacks/edge-stack.js";
import { ObservabilityStack } from "../lib/stacks/observability-stack.js";

const app = new cdk.App();

// Apply cdk-nag AwsSolutions checks
cdk.Aspects.of(app).add(new AwsSolutionsChecks({ verbose: true }));

const environment = app.node.tryGetContext("environment") ?? "prod";
const githubOrg = app.node.tryGetContext("githubOrg") ?? "aws-debut";
const githubRepo = app.node.tryGetContext("githubRepo") ?? "aws-debut";

const env: cdk.Environment = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION ?? "us-east-1",
};

// --- Walking Skeleton (backward compatibility) ---
new WalkingSkeletonStack(app, "AwsDebutWalkingSkeleton", { env });

// --- Production Multi-Stack Architecture ---

// 1. Network + Security Groups
const networkStack = new NetworkStack(app, "AwsDebutNetwork", {
  env,
  environment,
});

// 2. IAM + Cognito
const securityStack = new SecurityStack(app, "AwsDebutSecurity", {
  env,
  environment,
  githubOrg,
  githubRepo,
  callbackUrls: [
    "https://debut.example.com/auth/callback",
    "http://localhost:3000/auth/callback",
  ],
  logoutUrls: [
    "https://debut.example.com/",
    "http://localhost:3000/",
  ],
});

// 3. Data (RDS + Redis)
const dataStack = new DataStack(app, "AwsDebutData", {
  env,
  vpc: networkStack.vpc,
  rdsSg: networkStack.security.rdsSg,
  redisSg: networkStack.security.redisSg,
  environment,
});
dataStack.addDependency(networkStack);

// 4. Storage (S3 + ECR + SQS + Scheduler)
const storageStack = new StorageStack(app, "AwsDebutStorage", {
  env,
  environment,
});

// 5. Compute (ECS Cluster + 5 Services)
const computeStack = new ComputeStack(app, "AwsDebutCompute", {
  env,
  vpc: networkStack.vpc,
  security: networkStack.security,
  iamConstruct: securityStack.iam,
  ecrRepos: storageStack.storage.ecrRepos,
  dbSecretArn: dataStack.data.dbSecret.secretFullArn!,
  redisEndpoint: dataStack.data.redisEndpoint,
  redisPort: dataStack.data.redisPort,
  aiJobQueueUrl: storageStack.queues.aiJobQueue.queueUrl,
  crawlerQueueUrl: storageStack.queues.crawlerQueue.queueUrl,
  assetsBucketName: storageStack.storage.assetsBucket.bucketName,
  cdnDomainName: "", // Populated after edge stack CDN is created
  cognitoUserPoolId: securityStack.cognito.userPool.userPoolId,
  cognitoClientId: securityStack.cognito.userPoolClient.userPoolClientId,
  environment,
});
computeStack.addDependency(networkStack);
computeStack.addDependency(securityStack);
computeStack.addDependency(dataStack);
computeStack.addDependency(storageStack);

// 6. Edge (ALB + CloudFront + WAF)
const edgeStack = new EdgeStack(app, "AwsDebutEdge", {
  env,
  vpc: networkStack.vpc,
  albSg: networkStack.security.albSg,
  assetsBucket: storageStack.storage.assetsBucket,
  albLogsBucket: storageStack.storage.albLogsBucket,
  webService: computeStack.compute.fargateServices.get("web-shell")!,
  apiService: computeStack.compute.fargateServices.get("platform-api")!,
  interviewService: computeStack.compute.fargateServices.get("interview-runtime")!,
  environment,
});
edgeStack.addDependency(computeStack);
edgeStack.addDependency(storageStack);

// 7. Observability (CloudWatch + SNS)
const observabilityStack = new ObservabilityStack(app, "AwsDebutObservability", {
  env,
  environment,
  clusterName: `aws-debut-${environment}`,
  serviceNames: ["web-shell", "platform-api", "interview-runtime", "ai-job-worker", "crawler-task"],
});
observabilityStack.addDependency(computeStack);

// --- Stack Outputs ---
new cdk.CfnOutput(networkStack, "VpcId", {
  value: networkStack.vpc.vpcId,
  exportName: "AwsDebut-VpcId",
});

new cdk.CfnOutput(edgeStack, "AlbDns", {
  value: edgeStack.edge.alb.loadBalancerDnsName,
  exportName: "AwsDebut-AlbDns",
});

new cdk.CfnOutput(edgeStack, "CdnDomain", {
  value: edgeStack.edge.cdn.distributionDomainName,
  exportName: "AwsDebut-CdnDomain",
});

new cdk.CfnOutput(securityStack, "CognitoDomain", {
  value: `${securityStack.cognito.userPoolDomain.domainName}.auth.us-east-1.amazoncognito.com`,
  exportName: "AwsDebut-CognitoDomain",
});

new cdk.CfnOutput(dataStack, "RdsEndpoint", {
  value: dataStack.data.database.instanceEndpoint.hostname,
  exportName: "AwsDebut-RdsEndpoint",
});
