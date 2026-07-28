import { describe, it, expect } from "vitest";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { IamConstruct } from "../../lib/constructs/iam-construct.js";

describe("IamConstruct", () => {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, "TestStack", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  new IamConstruct(stack, "Iam", {
    githubOrg: "test-org",
    githubRepo: "test-repo",
    environment: "test",
  });
  const template = Template.fromStack(stack);

  it("creates GitHub OIDC provider", () => {
    template.hasResourceProperties("Custom::AWSCDKOpenIdConnectProvider", {
      Url: "https://token.actions.githubusercontent.com",
      ClientIDList: ["sts.amazonaws.com"],
    });
  });

  it("creates deploy role with OIDC federation", () => {
    template.hasResourceProperties("AWS::IAM::Role", {
      RoleName: "aws-debut-test-deploy",
    });
  });

  it("creates ECS execution role", () => {
    template.hasResourceProperties("AWS::IAM::Role", {
      RoleName: "aws-debut-test-ecs-execution",
    });
  });

  it("creates per-service task roles", () => {
    template.hasResourceProperties("AWS::IAM::Role", {
      RoleName: "aws-debut-test-web-task",
    });
    template.hasResourceProperties("AWS::IAM::Role", {
      RoleName: "aws-debut-test-api-task",
    });
    template.hasResourceProperties("AWS::IAM::Role", {
      RoleName: "aws-debut-test-interview-task",
    });
    template.hasResourceProperties("AWS::IAM::Role", {
      RoleName: "aws-debut-test-worker-task",
    });
    template.hasResourceProperties("AWS::IAM::Role", {
      RoleName: "aws-debut-test-crawler-task",
    });
  });

  it("creates permission boundary policy", () => {
    template.hasResourceProperties("AWS::IAM::ManagedPolicy", {
      ManagedPolicyName: "aws-debut-test-boundary",
    });
  });

  it("snapshot matches", () => {
    expect(template.toJSON()).toMatchSnapshot();
  });
});
