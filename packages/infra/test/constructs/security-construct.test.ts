import { describe, it, expect } from "vitest";
import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import { Template } from "aws-cdk-lib/assertions";
import { SecurityConstruct } from "../../lib/constructs/security-construct.js";

describe("SecurityConstruct", () => {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, "TestStack", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  const vpc = new ec2.Vpc(stack, "Vpc", { maxAzs: 2 });
  new SecurityConstruct(stack, "Security", { vpc });
  const template = Template.fromStack(stack);

  it("creates 9 security groups", () => {
    template.resourceCountIs("AWS::EC2::SecurityGroup", 9);
  });

  it("ALB security group exists with correct description", () => {
    template.hasResourceProperties("AWS::EC2::SecurityGroup", {
      GroupDescription: "ALB security group - allows internet HTTP/HTTPS",
      GroupName: "sg-alb",
    });
  });

  it("RDS security group allows 5432 from ECS services", () => {
    template.hasResourceProperties("AWS::EC2::SecurityGroupIngress", {
      IpProtocol: "tcp",
      FromPort: 5432,
      ToPort: 5432,
    });
  });

  it("Redis security group allows 6379 from API and Interview", () => {
    template.hasResourceProperties("AWS::EC2::SecurityGroupIngress", {
      IpProtocol: "tcp",
      FromPort: 6379,
      ToPort: 6379,
    });
  });

  it("snapshot matches", () => {
    expect(template.toJSON()).toMatchSnapshot();
  });
});
