import { Construct } from "constructs";
import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as elbv2 from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as logs from "aws-cdk-lib/aws-logs";

export interface FargateServiceProps {
  cluster: ecs.ICluster;
  serviceName: string;
  cpu?: number;
  memoryLimitMiB?: number;
  containerPort: number;
  healthCheckPath?: string;
  environment?: Record<string, string>;
  secrets?: Record<string, ecs.Secret>;
  listener: elbv2.IApplicationListener;
  priority: number;
  pathPatterns: string[];
}

export class FargateService extends Construct {
  public readonly service: ecs.FargateService;
  public readonly logGroup: logs.LogGroup;

  constructor(scope: Construct, id: string, props: FargateServiceProps) {
    super(scope, id);

    this.logGroup = new logs.LogGroup(this, "LogGroup", {
      logGroupName: `/aws-debut/${props.serviceName}`,
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const taskDefinition = new ecs.FargateTaskDefinition(this, "TaskDef", {
      cpu: props.cpu ?? 256,
      memoryLimitMiB: props.memoryLimitMiB ?? 512,
    });

    taskDefinition.addContainer("Container", {
      image: ecs.ContainerImage.fromRegistry("public.ecr.aws/docker/library/nginx:alpine"),
      portMappings: [{ containerPort: props.containerPort }],
      environment: props.environment,
      secrets: props.secrets,
      logging: ecs.LogDrivers.awsLogs({
        logGroup: this.logGroup,
        streamPrefix: props.serviceName,
      }),
    });

    this.service = new ecs.FargateService(this, "Service", {
      cluster: props.cluster,
      taskDefinition,
      desiredCount: 1,
      assignPublicIp: false,
    });

    const targetGroup = new elbv2.ApplicationTargetGroup(this, "TargetGroup", {
      vpc: props.cluster.vpc,
      port: props.containerPort,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [this.service],
      healthCheck: props.healthCheckPath
        ? { path: props.healthCheckPath, healthyThresholdCount: 2 }
        : undefined,
    });

    new elbv2.ApplicationListenerRule(this, "ListenerRule", {
      listener: props.listener,
      priority: props.priority,
      conditions: [elbv2.ListenerCondition.pathPatterns(props.pathPatterns)],
      targetGroups: [targetGroup],
    });
  }
}
