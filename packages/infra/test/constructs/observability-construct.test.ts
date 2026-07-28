import { describe, it, expect } from "vitest";
import * as cdk from "aws-cdk-lib";
import * as logs from "aws-cdk-lib/aws-logs";
import { Template } from "aws-cdk-lib/assertions";
import { ObservabilityConstruct } from "../../lib/constructs/observability-construct.js";

describe("ObservabilityConstruct", () => {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, "TestStack", {
    env: { account: "123456789012", region: "us-east-1" },
  });

  // Create log groups that the construct references
  const services = ["web-shell", "platform-api"];
  for (const svc of services) {
    new logs.LogGroup(stack, `LogGroup-${svc}`, {
      logGroupName: `/aws-debut/test/${svc}`,
    });
  }

  new ObservabilityConstruct(stack, "Observability", {
    environment: "test",
    clusterName: "aws-debut-test",
    serviceNames: services,
  });
  const template = Template.fromStack(stack);

  it("creates SNS alarm topic", () => {
    template.hasResourceProperties("AWS::SNS::Topic", {
      TopicName: "aws-debut-test-alarms",
    });
  });

  it("creates SNS critical topic", () => {
    template.hasResourceProperties("AWS::SNS::Topic", {
      TopicName: "aws-debut-test-critical",
    });
  });

  it("creates per-service error metric filters", () => {
    template.resourceCountIs("AWS::Logs::MetricFilter", 2);
  });

  it("creates cluster CPU and memory alarms", () => {
    template.hasResourceProperties("AWS::CloudWatch::Alarm", {
      AlarmName: "aws-debut-test-cluster-cpu",
      Threshold: 80,
    });
    template.hasResourceProperties("AWS::CloudWatch::Alarm", {
      AlarmName: "aws-debut-test-cluster-memory",
      Threshold: 85,
    });
  });

  it("creates a CloudWatch dashboard", () => {
    template.hasResourceProperties("AWS::CloudWatch::Dashboard", {
      DashboardName: "aws-debut-test",
    });
  });

  it("snapshot matches", () => {
    expect(template.toJSON()).toMatchSnapshot();
  });
});
