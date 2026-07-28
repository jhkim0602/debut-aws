import { Construct } from "constructs";
import * as cdk from "aws-cdk-lib";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as ecr from "aws-cdk-lib/aws-ecr";

export interface StorageConstructProps {
  readonly environment: string;
}

export class StorageConstruct extends Construct {
  public readonly assetsBucket: s3.Bucket;
  public readonly deployAuditBucket: s3.Bucket;
  public readonly albLogsBucket: s3.Bucket;
  public readonly ecrRepos: Record<string, ecr.Repository>;

  constructor(scope: Construct, id: string, _props: StorageConstructProps) {
    super(scope, id);

    const accountId = cdk.Stack.of(this).account;

    // S3 — Static Assets (CloudFront origin)
    this.assetsBucket = new s3.Bucket(this, "AssetsBucket", {
      bucketName: `aws-debut-assets-${accountId}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      versioned: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          noncurrentVersionExpiration: cdk.Duration.days(30),
        },
      ],
      cors: [
        {
          allowedMethods: [s3.HttpMethods.GET],
          allowedOrigins: ["*"],
          allowedHeaders: ["*"],
          maxAge: 86400,
        },
      ],
    });

    // S3 — Deploy Audit (CI/CD artifact trail)
    this.deployAuditBucket = new s3.Bucket(this, "DeployAuditBucket", {
      bucketName: `aws-debut-deploy-audit-${accountId}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      versioned: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          expiration: cdk.Duration.days(365),
          transitions: [
            {
              storageClass: s3.StorageClass.INFREQUENT_ACCESS,
              transitionAfter: cdk.Duration.days(90),
            },
          ],
        },
      ],
    });

    // S3 — ALB Access Logs
    this.albLogsBucket = new s3.Bucket(this, "AlbLogsBucket", {
      bucketName: `aws-debut-alb-logs-${accountId}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      lifecycleRules: [
        {
          expiration: cdk.Duration.days(90),
        },
      ],
    });

    // ECR Repositories (5 services)
    const services = ["web-shell", "platform-api", "interview-runtime", "ai-job-worker", "crawler-task"];
    this.ecrRepos = {};

    for (const svc of services) {
      this.ecrRepos[svc] = new ecr.Repository(this, `Ecr${this.pascalCase(svc)}`, {
        repositoryName: `aws-debut/${svc}`,
        imageScanOnPush: true,
        lifecycleRules: [
          {
            maxImageCount: 10,
            rulePriority: 1,
            description: "Keep last 10 images",
          },
        ],
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      });
    }
  }

  private pascalCase(s: string): string {
    return s
      .split("-")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join("");
  }
}
