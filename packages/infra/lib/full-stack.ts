import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as rds from "aws-cdk-lib/aws-rds";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as elbv2 from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as sqs from "aws-cdk-lib/aws-sqs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import { Construct } from "constructs";
import { FargateService } from "./constructs/fargate-service.js";

export class FullStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // --- Networking ---
    const vpc = new ec2.Vpc(this, "Vpc", {
      maxAzs: 2,
      natGateways: 1,
    });

    // --- Database ---
    const db = new rds.DatabaseInstance(this, "Database", {
      engine: rds.DatabaseInstanceEngine.postgres({
        version: rds.PostgresEngineVersion.VER_16_3,
      }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.SMALL),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      multiAz: false,
      allocatedStorage: 20,
      maxAllocatedStorage: 100,
      databaseName: "awsdebut",
      credentials: rds.Credentials.fromGeneratedSecret("awsdebut_admin"),
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      deletionProtection: true,
      backupRetention: cdk.Duration.days(7),
    });

    // --- Auth ---
    const userPool = new cognito.UserPool(this, "UserPool", {
      userPoolName: "aws-debut-users",
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      mfa: cognito.Mfa.OPTIONAL,
      mfaSecondFactor: { sms: false, otp: true },
      passwordPolicy: {
        minLength: 8,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: false,
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const userPoolDomain = userPool.addDomain("Domain", {
      cognitoDomain: { domainPrefix: `aws-debut-${cdk.Aws.ACCOUNT_ID}` },
    });

    const userPoolClient = userPool.addClient("AppClient", {
      userPoolClientName: "aws-debut-app",
      generateSecret: true,
      authFlows: { userSrp: true },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: ["https://debut.example.com/auth/callback", "http://localhost:3000/auth/callback"],
        logoutUrls: ["https://debut.example.com/", "http://localhost:3000/"],
      },
    });

    // --- SQS ---
    const aiJobDlq = new sqs.Queue(this, "AiJobDlq", {
      queueName: "aws-debut-ai-jobs-dlq",
      retentionPeriod: cdk.Duration.days(14),
    });

    const aiJobQueue = new sqs.Queue(this, "AiJobQueue", {
      queueName: "aws-debut-ai-jobs",
      visibilityTimeout: cdk.Duration.minutes(5),
      deadLetterQueue: { queue: aiJobDlq, maxReceiveCount: 3 },
    });

    const crawlerQueue = new sqs.Queue(this, "CrawlerQueue", {
      queueName: "aws-debut-crawler-tasks",
      visibilityTimeout: cdk.Duration.minutes(10),
    });

    // --- S3 (assets) ---
    const assetsBucket = new s3.Bucket(this, "AssetsBucket", {
      bucketName: `aws-debut-assets-${cdk.Aws.ACCOUNT_ID}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      cors: [{
        allowedMethods: [s3.HttpMethods.GET],
        allowedOrigins: ["*"],
        allowedHeaders: ["*"],
      }],
    });

    // --- CloudFront ---
    const cdn = new cloudfront.Distribution(this, "CDN", {
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(assetsBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      },
    });

    // --- EventBridge (crawler schedule) ---
    const crawlerRule = new events.Rule(this, "CrawlerSchedule", {
      schedule: events.Schedule.rate(cdk.Duration.hours(6)),
    });
    crawlerRule.addTarget(new targets.SqsQueue(crawlerQueue));

    // --- ECS Cluster ---
    const cluster = new ecs.Cluster(this, "Cluster", {
      vpc,
      clusterName: "aws-debut",
      containerInsights: true,
    });

    // --- ALB ---
    const alb = new elbv2.ApplicationLoadBalancer(this, "Alb", {
      vpc,
      internetFacing: true,
    });

    const listener = alb.addListener("HttpListener", {
      port: 80,
      defaultAction: elbv2.ListenerAction.fixedResponse(404, {
        messageBody: "Not Found",
      }),
    });

    const dbSecret = db.secret!;
    const cognitoEnv = {
      COGNITO_USER_POOL_ID: userPool.userPoolId,
      COGNITO_REGION: this.region,
      COGNITO_CLIENT_ID: userPoolClient.userPoolClientId,
    };

    // --- D2: Platform API ---
    const platformApi = new FargateService(this, "PlatformApi", {
      cluster,
      serviceName: "platform-api",
      cpu: 512,
      memoryLimitMiB: 1024,
      containerPort: 3001,
      healthCheckPath: "/health",
      environment: {
        ...cognitoEnv,
        SQS_AI_JOB_QUEUE_URL: aiJobQueue.queueUrl,
        ASSETS_BUCKET: assetsBucket.bucketName,
        CDN_URL: `https://${cdn.distributionDomainName}`,
      },
      secrets: {
        DATABASE_URL: ecs.Secret.fromSecretsManager(dbSecret),
      },
      listener,
      priority: 10,
      pathPatterns: ["/api/*", "/profile", "/resumes*", "/cover-letters*", "/portfolios*", "/jobs*", "/interviews*", "/communities*", "/notifications*", "/ai-jobs*", "/content*", "/identity*", "/health"],
    });

    // --- D1: Web Shell ---
    const webShell = new FargateService(this, "WebShell", {
      cluster,
      serviceName: "web-shell",
      containerPort: 3000,
      environment: {
        NEXT_PUBLIC_API_URL: `http://${alb.loadBalancerDnsName}`,
        CDN_URL: `https://${cdn.distributionDomainName}`,
      },
      listener,
      priority: 50,
      pathPatterns: ["/*"],
    });

    // --- D3: Interview Runtime ---
    const interviewRuntime = new FargateService(this, "InterviewRuntime", {
      cluster,
      serviceName: "interview-runtime",
      containerPort: 8000,
      healthCheckPath: "/health",
      environment: {
        ...cognitoEnv,
        AWS_REGION: this.region,
      },
      secrets: {
        DATABASE_URL: ecs.Secret.fromSecretsManager(dbSecret),
      },
      listener,
      priority: 5,
      pathPatterns: ["/ws/interview*"],
    });

    // --- D4: AI Job Worker ---
    const aiWorkerTaskDef = new ecs.FargateTaskDefinition(this, "AiWorkerTaskDef", {
      cpu: 512,
      memoryLimitMiB: 1024,
    });
    aiWorkerTaskDef.addContainer("Worker", {
      image: ecs.ContainerImage.fromRegistry("public.ecr.aws/docker/library/python:3.12-slim"),
      environment: {
        SQS_QUEUE_URL: aiJobQueue.queueUrl,
        AWS_REGION: this.region,
        BEDROCK_MODEL_ID: "anthropic.claude-sonnet-4-20250514",
      },
      secrets: {
        DATABASE_URL: ecs.Secret.fromSecretsManager(dbSecret),
      },
      logging: ecs.LogDrivers.awsLogs({
        logGroup: new cdk.aws_logs.LogGroup(this, "AiWorkerLogs", {
          logGroupName: "/aws-debut/ai-job-worker",
          retention: cdk.aws_logs.RetentionDays.ONE_WEEK,
          removalPolicy: cdk.RemovalPolicy.DESTROY,
        }),
        streamPrefix: "worker",
      }),
    });

    const aiWorker = new ecs.FargateService(this, "AiWorkerService", {
      cluster,
      taskDefinition: aiWorkerTaskDef,
      desiredCount: 1,
      assignPublicIp: false,
    });

    // --- D5: Crawler Task (triggered by EventBridge, not always-on) ---
    const crawlerTaskDef = new ecs.FargateTaskDefinition(this, "CrawlerTaskDef", {
      cpu: 256,
      memoryLimitMiB: 512,
    });
    crawlerTaskDef.addContainer("Crawler", {
      image: ecs.ContainerImage.fromRegistry("public.ecr.aws/docker/library/python:3.12-slim"),
      environment: {
        SQS_QUEUE_URL: crawlerQueue.queueUrl,
        AWS_REGION: this.region,
      },
      secrets: {
        DATABASE_URL: ecs.Secret.fromSecretsManager(dbSecret),
      },
      logging: ecs.LogDrivers.awsLogs({
        logGroup: new cdk.aws_logs.LogGroup(this, "CrawlerLogs", {
          logGroupName: "/aws-debut/crawler-task",
          retention: cdk.aws_logs.RetentionDays.ONE_WEEK,
          removalPolicy: cdk.RemovalPolicy.DESTROY,
        }),
        streamPrefix: "crawler",
      }),
    });

    // --- Permissions ---
    db.connections.allowFrom(platformApi.service, ec2.Port.tcp(5432));
    db.connections.allowFrom(interviewRuntime.service, ec2.Port.tcp(5432));
    aiJobQueue.grantSendMessages(platformApi.service.taskDefinition.taskRole);
    aiJobQueue.grantConsumeMessages(aiWorkerTaskDef.taskRole);
    crawlerQueue.grantConsumeMessages(crawlerTaskDef.taskRole);
    assetsBucket.grantReadWrite(platformApi.service.taskDefinition.taskRole);
    assetsBucket.grantRead(webShell.service.taskDefinition.taskRole);

    // --- Outputs ---
    new cdk.CfnOutput(this, "ALBDns", { value: alb.loadBalancerDnsName });
    new cdk.CfnOutput(this, "CDNDomain", { value: cdn.distributionDomainName });
    new cdk.CfnOutput(this, "CognitoDomain", {
      value: `${userPoolDomain.domainName}.auth.${this.region}.amazoncognito.com`,
    });
    new cdk.CfnOutput(this, "RdsEndpoint", { value: db.instanceEndpoint.hostname });
    new cdk.CfnOutput(this, "AiJobQueueUrl", { value: aiJobQueue.queueUrl });
    new cdk.CfnOutput(this, "AssetsBucket", { value: assetsBucket.bucketName });
  }
}
