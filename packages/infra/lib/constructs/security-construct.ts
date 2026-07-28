import { Construct } from "constructs";
import * as ec2 from "aws-cdk-lib/aws-ec2";

export interface SecurityConstructProps {
  readonly vpc: ec2.IVpc;
}

export class SecurityConstruct extends Construct {
  public readonly albSg: ec2.SecurityGroup;
  public readonly ecsWebSg: ec2.SecurityGroup;
  public readonly ecsApiSg: ec2.SecurityGroup;
  public readonly ecsInterviewSg: ec2.SecurityGroup;
  public readonly ecsWorkerSg: ec2.SecurityGroup;
  public readonly ecsCrawlerSg: ec2.SecurityGroup;
  public readonly rdsSg: ec2.SecurityGroup;
  public readonly redisSg: ec2.SecurityGroup;
  public readonly vpcEndpointsSg: ec2.SecurityGroup;

  constructor(scope: Construct, id: string, props: SecurityConstructProps) {
    super(scope, id);

    const { vpc } = props;

    // sg-alb: Internet → ALB (80, 443)
    this.albSg = new ec2.SecurityGroup(this, "AlbSg", {
      vpc,
      securityGroupName: "sg-alb",
      description: "ALB security group - allows internet HTTP/HTTPS",
      allowAllOutbound: true,
    });
    this.albSg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80), "HTTP from internet");
    this.albSg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), "HTTPS from internet");

    // sg-ecs-web: ALB → Web Shell (3000)
    this.ecsWebSg = new ec2.SecurityGroup(this, "EcsWebSg", {
      vpc,
      securityGroupName: "sg-ecs-web",
      description: "Web Shell ECS tasks",
      allowAllOutbound: true,
    });
    this.ecsWebSg.addIngressRule(this.albSg, ec2.Port.tcp(3000), "ALB to web-shell");

    // sg-ecs-api: ALB → Platform API (3001)
    this.ecsApiSg = new ec2.SecurityGroup(this, "EcsApiSg", {
      vpc,
      securityGroupName: "sg-ecs-api",
      description: "Platform API ECS tasks",
      allowAllOutbound: true,
    });
    this.ecsApiSg.addIngressRule(this.albSg, ec2.Port.tcp(3001), "ALB to platform-api");

    // sg-ecs-interview: ALB → Interview Runtime (8000)
    this.ecsInterviewSg = new ec2.SecurityGroup(this, "EcsInterviewSg", {
      vpc,
      securityGroupName: "sg-ecs-interview",
      description: "Interview Runtime ECS tasks",
      allowAllOutbound: true,
    });
    this.ecsInterviewSg.addIngressRule(this.albSg, ec2.Port.tcp(8000), "ALB to interview-runtime");

    // sg-ecs-worker: Internal only (no inbound from ALB)
    this.ecsWorkerSg = new ec2.SecurityGroup(this, "EcsWorkerSg", {
      vpc,
      securityGroupName: "sg-ecs-worker",
      description: "AI Job Worker ECS tasks",
      allowAllOutbound: true,
    });

    // sg-ecs-crawler: Internal only (no inbound from ALB)
    this.ecsCrawlerSg = new ec2.SecurityGroup(this, "EcsCrawlerSg", {
      vpc,
      securityGroupName: "sg-ecs-crawler",
      description: "Crawler task ECS",
      allowAllOutbound: true,
    });

    // sg-rds: ECS services → RDS (5432)
    this.rdsSg = new ec2.SecurityGroup(this, "RdsSg", {
      vpc,
      securityGroupName: "sg-rds",
      description: "RDS PostgreSQL",
      allowAllOutbound: false,
    });
    this.rdsSg.addIngressRule(this.ecsApiSg, ec2.Port.tcp(5432), "platform-api to RDS");
    this.rdsSg.addIngressRule(this.ecsInterviewSg, ec2.Port.tcp(5432), "interview-runtime to RDS");
    this.rdsSg.addIngressRule(this.ecsWorkerSg, ec2.Port.tcp(5432), "ai-worker to RDS");
    this.rdsSg.addIngressRule(this.ecsCrawlerSg, ec2.Port.tcp(5432), "crawler to RDS");

    // sg-redis: ECS API + Interview → Redis (6379)
    this.redisSg = new ec2.SecurityGroup(this, "RedisSg", {
      vpc,
      securityGroupName: "sg-redis",
      description: "ElastiCache Redis",
      allowAllOutbound: false,
    });
    this.redisSg.addIngressRule(this.ecsApiSg, ec2.Port.tcp(6379), "platform-api to Redis");
    this.redisSg.addIngressRule(this.ecsInterviewSg, ec2.Port.tcp(6379), "interview-runtime to Redis");

    // sg-vpc-endpoints: ECS tasks → VPC endpoints (443)
    this.vpcEndpointsSg = new ec2.SecurityGroup(this, "VpcEndpointsSg", {
      vpc,
      securityGroupName: "sg-vpc-endpoints",
      description: "VPC Interface Endpoints",
      allowAllOutbound: false,
    });
    this.vpcEndpointsSg.addIngressRule(this.ecsWebSg, ec2.Port.tcp(443), "web to endpoints");
    this.vpcEndpointsSg.addIngressRule(this.ecsApiSg, ec2.Port.tcp(443), "api to endpoints");
    this.vpcEndpointsSg.addIngressRule(this.ecsInterviewSg, ec2.Port.tcp(443), "interview to endpoints");
    this.vpcEndpointsSg.addIngressRule(this.ecsWorkerSg, ec2.Port.tcp(443), "worker to endpoints");
    this.vpcEndpointsSg.addIngressRule(this.ecsCrawlerSg, ec2.Port.tcp(443), "crawler to endpoints");
  }
}
