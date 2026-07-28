import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as ecr from "aws-cdk-lib/aws-ecr";
import { Construct } from "constructs";
import { ComputeConstruct, ServiceConfig } from "../constructs/compute-construct.js";
import { SecurityConstruct } from "../constructs/security-construct.js";
import { IamConstruct } from "../constructs/iam-construct.js";

export interface ComputeStackProps extends cdk.StackProps {
  readonly vpc: ec2.IVpc;
  readonly security: SecurityConstruct;
  readonly iamConstruct: IamConstruct;
  readonly ecrRepos: Record<string, ecr.IRepository>;
  readonly dbSecretArn: string;
  readonly redisEndpoint: string;
  readonly redisPort: string;
  readonly aiJobQueueUrl: string;
  readonly crawlerQueueUrl: string;
  readonly assetsBucketName: string;
  readonly cdnDomainName: string;
  readonly cognitoUserPoolId: string;
  readonly cognitoClientId: string;
  readonly environment: string;
}

export class ComputeStack extends cdk.Stack {
  public readonly compute: ComputeConstruct;

  constructor(scope: Construct, id: string, props: ComputeStackProps) {
    super(scope, id, props);

    const region = this.region;

    const dbSecret = ecs.Secret.fromSecretsManager(
      cdk.aws_secretsmanager.Secret.fromSecretCompleteArn(this, "DbSecret", props.dbSecretArn)
    );

    const commonEnv: Record<string, string> = {
      AWS_REGION: region,
      NODE_ENV: "production",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318",
      OTEL_SERVICE_NAME: "", // overridden per service
    };

    const services: ServiceConfig[] = [
      // S1: Web Shell
      {
        name: "web-shell",
        cpu: 256,
        memoryMiB: 512,
        containerPort: 3000,
        desiredCount: 2,
        minCount: 2,
        maxCount: 4,
        healthCheckPath: "/",
        taskRole: props.iamConstruct.webTaskRole,
        securityGroup: props.security.ecsWebSg,
        environment: {
          ...commonEnv,
          OTEL_SERVICE_NAME: "web-shell",
          NEXT_PUBLIC_API_URL: "/api",
          CDN_URL: `https://${props.cdnDomainName}`,
          COGNITO_CLIENT_ID: props.cognitoClientId,
        },
      },
      // S2: Platform API (stop-before-start)
      {
        name: "platform-api",
        cpu: 512,
        memoryMiB: 1024,
        containerPort: 3001,
        desiredCount: 1,
        minCount: 1,
        maxCount: 3,
        healthCheckPath: "/health",
        taskRole: props.iamConstruct.apiTaskRole,
        securityGroup: props.security.ecsApiSg,
        stopBeforeStart: true,
        environment: {
          ...commonEnv,
          OTEL_SERVICE_NAME: "platform-api",
          COGNITO_USER_POOL_ID: props.cognitoUserPoolId,
          COGNITO_CLIENT_ID: props.cognitoClientId,
          COGNITO_REGION: region,
          SQS_AI_JOB_QUEUE_URL: props.aiJobQueueUrl,
          ASSETS_BUCKET: props.assetsBucketName,
          CDN_URL: `https://${props.cdnDomainName}`,
          REDIS_URL: `rediss://${props.redisEndpoint}:${props.redisPort}`,
        },
        secrets: {
          DATABASE_URL: dbSecret,
        },
      },
      // S3: Interview Runtime
      {
        name: "interview-runtime",
        cpu: 512,
        memoryMiB: 1024,
        containerPort: 8000,
        desiredCount: 1,
        minCount: 1,
        maxCount: 2,
        healthCheckPath: "/health",
        taskRole: props.iamConstruct.interviewTaskRole,
        securityGroup: props.security.ecsInterviewSg,
        environment: {
          ...commonEnv,
          OTEL_SERVICE_NAME: "interview-runtime",
          COGNITO_USER_POOL_ID: props.cognitoUserPoolId,
          COGNITO_CLIENT_ID: props.cognitoClientId,
          COGNITO_REGION: region,
          REDIS_URL: `rediss://${props.redisEndpoint}:${props.redisPort}`,
        },
        secrets: {
          DATABASE_URL: dbSecret,
        },
      },
      // S4: AI Job Worker (no ALB)
      {
        name: "ai-job-worker",
        cpu: 512,
        memoryMiB: 1024,
        containerPort: 8080,
        desiredCount: 1,
        minCount: 1,
        maxCount: 3,
        taskRole: props.iamConstruct.workerTaskRole,
        securityGroup: props.security.ecsWorkerSg,
        noLoadBalancer: true,
        environment: {
          ...commonEnv,
          OTEL_SERVICE_NAME: "ai-job-worker",
          SQS_QUEUE_URL: props.aiJobQueueUrl,
          BEDROCK_MODEL_ID: "anthropic.claude-sonnet-4-20250514",
          ASSETS_BUCKET: props.assetsBucketName,
        },
        secrets: {
          DATABASE_URL: dbSecret,
        },
      },
      // S5: Crawler Task (no ALB)
      {
        name: "crawler-task",
        cpu: 256,
        memoryMiB: 512,
        containerPort: 8080,
        desiredCount: 0,
        minCount: 0,
        maxCount: 2,
        taskRole: props.iamConstruct.crawlerTaskRole,
        securityGroup: props.security.ecsCrawlerSg,
        noLoadBalancer: true,
        environment: {
          ...commonEnv,
          OTEL_SERVICE_NAME: "crawler-task",
          SQS_QUEUE_URL: props.crawlerQueueUrl,
        },
        secrets: {
          DATABASE_URL: dbSecret,
        },
      },
    ];

    this.compute = new ComputeConstruct(this, "Compute", {
      vpc: props.vpc,
      executionRole: props.iamConstruct.ecsExecutionRole,
      ecrRepos: props.ecrRepos,
      services,
      environment: props.environment,
    });
  }
}
