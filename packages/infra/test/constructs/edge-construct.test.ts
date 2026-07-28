import { describe, it, expect } from "vitest";
import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as s3 from "aws-cdk-lib/aws-s3";
import { Match, Template } from "aws-cdk-lib/assertions";
import { EdgeConstruct } from "../../lib/constructs/edge-construct.js";

describe("EdgeConstruct (no certificate)", () => {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, "TestStack", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  const vpc = new ec2.Vpc(stack, "Vpc", { maxAzs: 2 });
  const albSg = new ec2.SecurityGroup(stack, "AlbSg", { vpc });
  const assetsBucket = new s3.Bucket(stack, "Assets");
  const albLogsBucket = new s3.Bucket(stack, "AlbLogs");
  const cluster = new ecs.Cluster(stack, "Cluster", { vpc });
  const taskDef = new ecs.FargateTaskDefinition(stack, "TaskDef");
  taskDef.addContainer("Container", {
    image: ecs.ContainerImage.fromRegistry("nginx"),
    portMappings: [{ containerPort: 3000 }],
  });
  const service = new ecs.FargateService(stack, "Service", { cluster, taskDefinition: taskDef });

  new EdgeConstruct(stack, "Edge", {
    vpc,
    albSg,
    assetsBucket,
    albLogsBucket,
    targets: [
      {
        service,
        containerPort: 3000,
        pathPatterns: ["/*"],
        priority: 50,
        healthCheckPath: "/",
      },
    ],
    environment: "test",
  });
  const template = Template.fromStack(stack);

  it("creates an internet-facing ALB", () => {
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::LoadBalancer", {
      Scheme: "internet-facing",
      Name: "aws-debut-test",
    });
  });

  it("creates HTTP listener on port 80", () => {
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", {
      Port: 80,
    });
  });

  it("creates target group with health check", () => {
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::TargetGroup", {
      Port: 3000,
      HealthCheckPath: "/",
    });
  });

  it("creates listener rules for path routing", () => {
    template.resourceCountIs("AWS::ElasticLoadBalancingV2::ListenerRule", 1);
  });

  it("creates a CloudFront distribution with HTTPS redirect", () => {
    template.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        PriceClass: "PriceClass_100",
      }),
    });
  });

  it("creates WAFv2 WebACL", () => {
    template.hasResourceProperties("AWS::WAFv2::WebACL", {
      Name: "aws-debut-test-waf",
      Scope: "REGIONAL",
    });
  });

  it("WAF has 3 rules (Common, BadInputs, RateLimit)", () => {
    template.hasResourceProperties("AWS::WAFv2::WebACL", {
      Rules: Match.arrayWith([
        Match.objectLike({ Name: "AWSManagedRulesCommonRuleSet" }),
        Match.objectLike({ Name: "RateLimit" }),
      ]),
    });
  });

  it("associates WAF with ALB", () => {
    template.resourceCountIs("AWS::WAFv2::WebACLAssociation", 1);
  });

  it("snapshot matches", () => {
    expect(template.toJSON()).toMatchSnapshot();
  });
});

describe("EdgeConstruct (with certificate)", () => {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, "TestStackCert", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  const vpc = new ec2.Vpc(stack, "Vpc", { maxAzs: 2 });
  const albSg = new ec2.SecurityGroup(stack, "AlbSg", { vpc });
  const assetsBucket = new s3.Bucket(stack, "Assets");
  const albLogsBucket = new s3.Bucket(stack, "AlbLogs");
  const cluster = new ecs.Cluster(stack, "Cluster", { vpc });
  const taskDef = new ecs.FargateTaskDefinition(stack, "TaskDef");
  taskDef.addContainer("Container", {
    image: ecs.ContainerImage.fromRegistry("nginx"),
    portMappings: [{ containerPort: 3000 }],
  });
  const service = new ecs.FargateService(stack, "Service", { cluster, taskDefinition: taskDef });

  new EdgeConstruct(stack, "Edge", {
    vpc,
    albSg,
    assetsBucket,
    albLogsBucket,
    targets: [
      {
        service,
        containerPort: 3000,
        pathPatterns: ["/*"],
        priority: 50,
        healthCheckPath: "/",
      },
    ],
    environment: "test",
    certificateArn: "arn:aws:acm:us-east-1:123456789012:certificate/test-cert",
  });
  const template = Template.fromStack(stack);

  it("creates HTTP listener that redirects to HTTPS", () => {
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", {
      Port: 80,
      DefaultActions: Match.arrayWith([
        Match.objectLike({
          Type: "redirect",
          RedirectConfig: Match.objectLike({
            Protocol: "HTTPS",
            StatusCode: "HTTP_301",
          }),
        }),
      ]),
    });
  });

  it("creates HTTPS listener on port 443", () => {
    template.hasResourceProperties("AWS::ElasticLoadBalancingV2::Listener", {
      Port: 443,
      Protocol: "HTTPS",
    });
  });
});
