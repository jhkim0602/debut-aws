import { describe, it, expect } from "vitest";
import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as iam from "aws-cdk-lib/aws-iam";
import { Template } from "aws-cdk-lib/assertions";
import { ComputeConstruct } from "../../lib/constructs/compute-construct.js";

describe("ComputeConstruct", () => {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, "TestStack", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  const vpc = new ec2.Vpc(stack, "Vpc", { maxAzs: 2 });
  const sg = new ec2.SecurityGroup(stack, "Sg", { vpc });
  const execRole = new iam.Role(stack, "ExecRole", {
    assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
  });
  const taskRole = new iam.Role(stack, "TaskRole", {
    assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
  });
  const repo = new ecr.Repository(stack, "Repo", { repositoryName: "test/web-shell" });

  new ComputeConstruct(stack, "Compute", {
    vpc,
    executionRole: execRole,
    ecrRepos: { "web-shell": repo },
    services: [
      {
        name: "web-shell",
        cpu: 256,
        memoryMiB: 512,
        containerPort: 3000,
        desiredCount: 2,
        minCount: 2,
        maxCount: 4,
        healthCheckPath: "/",
        taskRole,
        securityGroup: sg,
      },
      {
        name: "platform-api",
        cpu: 512,
        memoryMiB: 1024,
        containerPort: 3001,
        desiredCount: 1,
        minCount: 1,
        maxCount: 3,
        healthCheckPath: "/health",
        taskRole,
        securityGroup: sg,
        stopBeforeStart: true,
      },
    ],
    environment: "test",
  });
  const template = Template.fromStack(stack);

  it("creates an ECS cluster with container insights", () => {
    template.hasResourceProperties("AWS::ECS::Cluster", {
      ClusterName: "aws-debut-test",
      ClusterSettings: [{ Name: "containerInsights", Value: "enabled" }],
    });
  });

  it("creates task definitions for each service", () => {
    template.hasResourceProperties("AWS::ECS::TaskDefinition", {
      Family: "aws-debut-web-shell",
      Cpu: "256",
      Memory: "512",
    });
    template.hasResourceProperties("AWS::ECS::TaskDefinition", {
      Family: "aws-debut-platform-api",
      Cpu: "512",
      Memory: "1024",
    });
  });

  it("platform-api uses stop-before-start deployment", () => {
    template.hasResourceProperties("AWS::ECS::Service", {
      DeploymentConfiguration: {
        MinimumHealthyPercent: 0,
        MaximumPercent: 100,
        DeploymentCircuitBreaker: { Enable: true, Rollback: true },
      },
    });
  });

  it("containers have read-only root filesystem", () => {
    const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
    const hasReadOnly = Object.values(taskDefs).some((td: any) =>
      td.Properties?.ContainerDefinitions?.some(
        (c: any) => c.ReadonlyRootFilesystem === true
      )
    );
    expect(hasReadOnly).toBe(true);
  });

  it("creates auto-scaling targets", () => {
    template.resourceCountIs("AWS::ApplicationAutoScaling::ScalableTarget", 2);
  });

  it("snapshot matches", () => {
    expect(template.toJSON()).toMatchSnapshot();
  });
});
