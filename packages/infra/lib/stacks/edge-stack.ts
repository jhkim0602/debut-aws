import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as s3 from "aws-cdk-lib/aws-s3";
import { Construct } from "constructs";
import { EdgeConstruct, AlbTargetConfig } from "../constructs/edge-construct.js";

export interface EdgeStackProps extends cdk.StackProps {
  readonly vpc: ec2.IVpc;
  readonly albSg: ec2.ISecurityGroup;
  readonly assetsBucket: s3.IBucket;
  readonly albLogsBucket: s3.IBucket;
  readonly webService: ecs.FargateService;
  readonly apiService: ecs.FargateService;
  readonly interviewService: ecs.FargateService;
  readonly environment: string;
}

export class EdgeStack extends cdk.Stack {
  public readonly edge: EdgeConstruct;

  constructor(scope: Construct, id: string, props: EdgeStackProps) {
    super(scope, id, props);

    const targets: AlbTargetConfig[] = [
      {
        service: props.interviewService,
        containerPort: 8000,
        pathPatterns: ["/ws/interview*"],
        priority: 5,
        healthCheckPath: "/health",
      },
      {
        service: props.apiService,
        containerPort: 3001,
        pathPatterns: ["/api/*", "/health"],
        priority: 10,
        healthCheckPath: "/health",
      },
      {
        service: props.webService,
        containerPort: 3000,
        pathPatterns: ["/*"],
        priority: 50,
        healthCheckPath: "/",
      },
    ];

    this.edge = new EdgeConstruct(this, "Edge", {
      vpc: props.vpc,
      albSg: props.albSg,
      assetsBucket: props.assetsBucket,
      albLogsBucket: props.albLogsBucket,
      targets,
      environment: props.environment,
    });
  }
}
