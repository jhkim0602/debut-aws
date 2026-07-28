import { Construct } from "constructs";
import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";

export interface ServiceConfig {
  readonly name: string;
  readonly cpu: number;
  readonly memoryMiB: number;
  readonly containerPort: number;
  readonly desiredCount: number;
  readonly minCount: number;
  readonly maxCount: number;
  readonly healthCheckPath?: string;
  readonly taskRole: iam.IRole;
  readonly securityGroup: ec2.ISecurityGroup;
  readonly environment?: Record<string, string>;
  readonly secrets?: Record<string, ecs.Secret>;
  /** stop-before-start deployment (S2 platform-api) */
  readonly stopBeforeStart?: boolean;
  /** Disable ALB target (worker, crawler) */
  readonly noLoadBalancer?: boolean;
}

export interface ComputeConstructProps {
  readonly vpc: ec2.IVpc;
  readonly executionRole: iam.IRole;
  readonly ecrRepos: Record<string, ecr.IRepository>;
  readonly services: ServiceConfig[];
  readonly environment: string;
}

export class ComputeConstruct extends Construct {
  public readonly cluster: ecs.Cluster;
  public readonly fargateServices: Map<string, ecs.FargateService> = new Map();
  public readonly taskDefinitions: Map<string, ecs.FargateTaskDefinition> = new Map();

  constructor(scope: Construct, id: string, props: ComputeConstructProps) {
    super(scope, id);

    // ECS Cluster with Container Insights
    this.cluster = new ecs.Cluster(this, "Cluster", {
      vpc: props.vpc,
      clusterName: `aws-debut-${props.environment}`,
      containerInsights: true,
    });

    for (const svc of props.services) {
      this.createService(svc, props);
    }
  }

  private createService(svc: ServiceConfig, props: ComputeConstructProps): void {
    const id = this.pascalCase(svc.name);

    const logGroup = new logs.LogGroup(this, `${id}LogGroup`, {
      logGroupName: `/aws-debut/${props.environment}/${svc.name}`,
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const taskDef = new ecs.FargateTaskDefinition(this, `${id}TaskDef`, {
      family: `aws-debut-${svc.name}`,
      cpu: svc.cpu,
      memoryLimitMiB: svc.memoryMiB,
      executionRole: props.executionRole,
      taskRole: svc.taskRole,
    });

    // Application container from ECR
    const repo = props.ecrRepos[svc.name];
    const container = taskDef.addContainer(`${id}Container`, {
      image: repo
        ? ecs.ContainerImage.fromEcrRepository(repo, "latest")
        : ecs.ContainerImage.fromRegistry("public.ecr.aws/docker/library/nginx:alpine"),
      containerName: svc.name,
      portMappings: [{ containerPort: svc.containerPort }],
      environment: svc.environment ?? {},
      secrets: svc.secrets ?? {},
      logging: ecs.LogDrivers.awsLogs({
        logGroup,
        streamPrefix: svc.name,
      }),
      readonlyRootFilesystem: true,
      user: "1000:1000",
      healthCheck: svc.healthCheckPath
        ? {
            command: [
              "CMD-SHELL",
              `wget --no-verbose --tries=1 --spider http://localhost:${svc.containerPort}${svc.healthCheckPath} || exit 1`,
            ],
            interval: cdk.Duration.seconds(30),
            timeout: cdk.Duration.seconds(5),
            retries: 3,
            startPeriod: cdk.Duration.seconds(60),
          }
        : undefined,
    });

    // Writable tmp for non-root containers
    taskDef.addVolume({ name: "tmp" });
    container.addMountPoints({ sourceVolume: "tmp", containerPath: "/tmp", readOnly: false });

    // ADOT Sidecar for X-Ray traces
    taskDef.addContainer(`${id}Otel`, {
      image: ecs.ContainerImage.fromRegistry("public.ecr.aws/aws-observability/aws-otel-collector:latest"),
      containerName: "aws-otel-collector",
      essential: false,
      memoryReservationMiB: 64,
      environment: {
        AOT_CONFIG_CONTENT: JSON.stringify({
          extensions: { health_check: {} },
          receivers: { otlp: { protocols: { grpc: { endpoint: "0.0.0.0:4317" }, http: { endpoint: "0.0.0.0:4318" } } } },
          exporters: { awsxray: { region: "us-east-1" } },
          service: {
            extensions: ["health_check"],
            pipelines: { traces: { receivers: ["otlp"], exporters: ["awsxray"] } },
          },
        }),
      },
      logging: ecs.LogDrivers.awsLogs({
        logGroup,
        streamPrefix: "otel",
      }),
    });

    // Fargate Service
    const service = new ecs.FargateService(this, `${id}Service`, {
      cluster: this.cluster,
      taskDefinition: taskDef,
      desiredCount: svc.desiredCount,
      assignPublicIp: false,
      securityGroups: [svc.securityGroup],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      circuitBreaker: { rollback: true },
      deploymentController: { type: ecs.DeploymentControllerType.ECS },
      minHealthyPercent: svc.stopBeforeStart ? 0 : 100,
      maxHealthyPercent: svc.stopBeforeStart ? 100 : 200,
      enableExecuteCommand: true,
    });

    // Auto-scaling
    if (svc.maxCount > svc.minCount) {
      const scaling = service.autoScaleTaskCount({
        minCapacity: svc.minCount,
        maxCapacity: svc.maxCount,
      });

      scaling.scaleOnCpuUtilization(`${id}CpuScaling`, {
        targetUtilizationPercent: 70,
        scaleInCooldown: cdk.Duration.seconds(300),
        scaleOutCooldown: cdk.Duration.seconds(60),
      });

      scaling.scaleOnMemoryUtilization(`${id}MemoryScaling`, {
        targetUtilizationPercent: 80,
        scaleInCooldown: cdk.Duration.seconds(300),
        scaleOutCooldown: cdk.Duration.seconds(60),
      });
    }

    this.fargateServices.set(svc.name, service);
    this.taskDefinitions.set(svc.name, taskDef);
  }

  private pascalCase(s: string): string {
    return s
      .split("-")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join("");
  }
}
