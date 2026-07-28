import { Construct } from "constructs";
import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";

export interface IamConstructProps {
  readonly githubOrg: string;
  readonly githubRepo: string;
  readonly environment: string;
}

export class IamConstruct extends Construct {
  public readonly oidcProvider: iam.IOpenIdConnectProvider;
  public readonly deployRole: iam.Role;
  public readonly permissionBoundary: iam.ManagedPolicy;
  public readonly webTaskRole: iam.Role;
  public readonly apiTaskRole: iam.Role;
  public readonly interviewTaskRole: iam.Role;
  public readonly workerTaskRole: iam.Role;
  public readonly crawlerTaskRole: iam.Role;
  public readonly ecsExecutionRole: iam.Role;

  constructor(scope: Construct, id: string, props: IamConstructProps) {
    super(scope, id);

    const accountId = cdk.Stack.of(this).account;
    const region = cdk.Stack.of(this).region;

    // GitHub OIDC Provider
    this.oidcProvider = new iam.OpenIdConnectProvider(this, "GithubOidc", {
      url: "https://token.actions.githubusercontent.com",
      clientIds: ["sts.amazonaws.com"],
      thumbprints: ["6938fd4d98bab03faadb97b34396831e3780aea1"],
    });

    // Permission Boundary — limits what any role in the stack can do
    this.permissionBoundary = new iam.ManagedPolicy(this, "PermissionBoundary", {
      managedPolicyName: `aws-debut-${props.environment}-boundary`,
      statements: [
        new iam.PolicyStatement({
          sid: "AllowedServices",
          effect: iam.Effect.ALLOW,
          actions: [
            "ecs:*",
            "ecr:*",
            "logs:*",
            "s3:*",
            "sqs:*",
            "secretsmanager:GetSecretValue",
            "secretsmanager:DescribeSecret",
            "ssm:GetParameter*",
            "cloudwatch:PutMetricData",
            "xray:PutTraceSegments",
            "xray:PutTelemetryRecords",
            "bedrock:InvokeModel",
            "bedrock:InvokeModelWithResponseStream",
            "cognito-idp:*",
            "elasticache:*",
            "rds:*",
            "events:*",
            "sns:Publish",
          ],
          resources: ["*"],
        }),
        new iam.PolicyStatement({
          sid: "DenyEscalation",
          effect: iam.Effect.DENY,
          actions: [
            "iam:CreateUser",
            "iam:CreateRole",
            "iam:DeleteRole",
            "iam:AttachRolePolicy",
            "iam:DetachRolePolicy",
            "iam:PutRolePolicy",
            "iam:DeleteRolePolicy",
          ],
          resources: ["*"],
          conditions: {
            StringNotEquals: {
              "aws:RequestedRegion": region,
            },
          },
        }),
      ],
    });

    // GitHub Actions Deploy Role (OIDC federated)
    this.deployRole = new iam.Role(this, "DeployRole", {
      roleName: `aws-debut-${props.environment}-deploy`,
      assumedBy: new iam.FederatedPrincipal(
        this.oidcProvider.openIdConnectProviderArn,
        {
          StringEquals: {
            "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          },
          StringLike: {
            "token.actions.githubusercontent.com:sub": `repo:${props.githubOrg}/${props.githubRepo}:*`,
          },
        },
        "sts:AssumeRoleWithWebIdentity"
      ),
      maxSessionDuration: cdk.Duration.hours(1),
      permissionsBoundary: this.permissionBoundary,
    });

    // Deploy role gets CDK and ECS deploy permissions
    this.deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "CDKDeploy",
        actions: [
          "cloudformation:*",
          "s3:*",
          "iam:PassRole",
          "ecs:UpdateService",
          "ecs:DescribeServices",
          "ecs:DescribeTaskDefinition",
          "ecs:RegisterTaskDefinition",
          "ecs:DeregisterTaskDefinition",
          "ecr:GetAuthorizationToken",
          "ecr:BatchCheckLayerAvailability",
          "ecr:GetDownloadUrlForLayer",
          "ecr:BatchGetImage",
          "ecr:PutImage",
          "ecr:InitiateLayerUpload",
          "ecr:UploadLayerPart",
          "ecr:CompleteLayerUpload",
          "ssm:GetParameter",
          "sts:AssumeRole",
        ],
        resources: ["*"],
      })
    );

    // ECS Task Execution Role (shared — pulls images, reads secrets)
    this.ecsExecutionRole = new iam.Role(this, "EcsExecutionRole", {
      roleName: `aws-debut-${props.environment}-ecs-execution`,
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName("service-role/AmazonECSTaskExecutionRolePolicy"),
      ],
      permissionsBoundary: this.permissionBoundary,
    });

    this.ecsExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadSecrets",
        actions: [
          "secretsmanager:GetSecretValue",
          "ssm:GetParameters",
          "ssm:GetParameter",
        ],
        resources: [
          `arn:aws:secretsmanager:${region}:${accountId}:secret:aws-debut/*`,
          `arn:aws:ssm:${region}:${accountId}:parameter/aws-debut/*`,
        ],
      })
    );

    // Per-service task roles (least privilege)
    this.webTaskRole = this.createServiceTaskRole("Web", props.environment, [
      new iam.PolicyStatement({
        actions: ["s3:GetObject"],
        resources: [`arn:aws:s3:::aws-debut-assets-${accountId}/*`],
      }),
    ]);

    this.apiTaskRole = this.createServiceTaskRole("Api", props.environment, [
      new iam.PolicyStatement({
        actions: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
        resources: [`arn:aws:s3:::aws-debut-assets-${accountId}/*`],
      }),
      new iam.PolicyStatement({
        actions: ["sqs:SendMessage"],
        resources: [`arn:aws:sqs:${region}:${accountId}:aws-debut-ai-jobs`],
      }),
      new iam.PolicyStatement({
        actions: ["cognito-idp:AdminGetUser", "cognito-idp:AdminUpdateUserAttributes"],
        resources: [`arn:aws:cognito-idp:${region}:${accountId}:userpool/*`],
      }),
    ]);

    this.interviewTaskRole = this.createServiceTaskRole("Interview", props.environment, [
      new iam.PolicyStatement({
        actions: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
        resources: [`arn:aws:bedrock:${region}::foundation-model/*`],
      }),
      new iam.PolicyStatement({
        actions: ["transcribe:StartStreamTranscription"],
        resources: ["*"],
      }),
      new iam.PolicyStatement({
        actions: ["polly:SynthesizeSpeech"],
        resources: ["*"],
      }),
    ]);

    this.workerTaskRole = this.createServiceTaskRole("Worker", props.environment, [
      new iam.PolicyStatement({
        actions: ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"],
        resources: [`arn:aws:sqs:${region}:${accountId}:aws-debut-ai-jobs`],
      }),
      new iam.PolicyStatement({
        actions: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
        resources: [`arn:aws:bedrock:${region}::foundation-model/*`],
      }),
      new iam.PolicyStatement({
        actions: ["s3:GetObject", "s3:PutObject"],
        resources: [`arn:aws:s3:::aws-debut-assets-${accountId}/*`],
      }),
    ]);

    this.crawlerTaskRole = this.createServiceTaskRole("Crawler", props.environment, [
      new iam.PolicyStatement({
        actions: ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"],
        resources: [`arn:aws:sqs:${region}:${accountId}:aws-debut-crawler-tasks`],
      }),
      new iam.PolicyStatement({
        actions: ["s3:PutObject"],
        resources: [`arn:aws:s3:::aws-debut-assets-${accountId}/*`],
      }),
    ]);
  }

  private createServiceTaskRole(
    name: string,
    environment: string,
    statements: iam.PolicyStatement[]
  ): iam.Role {
    const role = new iam.Role(this, `${name}TaskRole`, {
      roleName: `aws-debut-${environment}-${name.toLowerCase()}-task`,
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      permissionsBoundary: this.permissionBoundary,
    });

    // All task roles get OTEL/X-Ray permissions
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          "xray:PutTraceSegments",
          "xray:PutTelemetryRecords",
          "cloudwatch:PutMetricData",
          "logs:CreateLogStream",
          "logs:PutLogEvents",
        ],
        resources: ["*"],
      })
    );

    for (const statement of statements) {
      role.addToPolicy(statement);
    }

    return role;
  }
}
