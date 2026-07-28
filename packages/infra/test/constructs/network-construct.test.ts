import { describe, it, expect } from "vitest";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { NetworkConstruct } from "../../lib/constructs/network-construct.js";

describe("NetworkConstruct", () => {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, "TestStack", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  new NetworkConstruct(stack, "Network", { environment: "test" });
  const template = Template.fromStack(stack);

  it("creates a VPC with correct CIDR", () => {
    template.hasResourceProperties("AWS::EC2::VPC", {
      CidrBlock: "10.0.0.0/16",
    });
  });

  it("creates 3 subnet types (public, private, isolated)", () => {
    // 2 AZs x 3 types = 6 subnets
    template.resourceCountIs("AWS::EC2::Subnet", 6);
  });

  it("creates exactly 1 NAT gateway", () => {
    template.resourceCountIs("AWS::EC2::NatGateway", 1);
  });

  it("creates a VPC flow log", () => {
    template.hasResourceProperties("AWS::EC2::FlowLog", {
      TrafficType: "ALL",
    });
  });

  it("creates S3 gateway endpoint", () => {
    template.hasResourceProperties("AWS::EC2::VPCEndpoint", {
      ServiceName: { "Fn::Join": ["", ["com.amazonaws.", { Ref: "AWS::Region" }, ".s3"]] },
      VpcEndpointType: "Gateway",
    });
  });

  it("creates interface endpoints for ECR, CloudWatch, etc.", () => {
    // At least 8 interface endpoints
    const resources = template.findResources("AWS::EC2::VPCEndpoint");
    const interfaceEndpoints = Object.values(resources).filter(
      (r: any) => r.Properties?.VpcEndpointType === "Interface"
    );
    expect(interfaceEndpoints.length).toBeGreaterThanOrEqual(8);
  });

  it("snapshot matches", () => {
    expect(template.toJSON()).toMatchSnapshot();
  });
});
