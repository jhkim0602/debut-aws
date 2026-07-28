import { describe, it, expect } from "vitest";
import * as cdk from "aws-cdk-lib";
import * as sqs from "aws-cdk-lib/aws-sqs";
import { Template } from "aws-cdk-lib/assertions";
import { SchedulerConstruct } from "../../lib/constructs/scheduler-construct.js";

describe("SchedulerConstruct", () => {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, "TestStack", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  const queue = new sqs.Queue(stack, "CrawlerQueue");
  new SchedulerConstruct(stack, "Scheduler", {
    crawlerQueue: queue,
    environment: "test",
  });
  const template = Template.fromStack(stack);

  it("creates an EventBridge rule", () => {
    template.hasResourceProperties("AWS::Events::Rule", {
      Name: "aws-debut-test-crawler-schedule",
      ScheduleExpression: "rate(6 hours)",
      State: "ENABLED",
    });
  });

  it("targets SQS queue", () => {
    const rules = template.findResources("AWS::Events::Rule");
    const ruleWithTarget = Object.values(rules).find(
      (r: any) => r.Properties?.Targets?.length > 0
    );
    expect(ruleWithTarget).toBeDefined();
  });

  it("snapshot matches", () => {
    expect(template.toJSON()).toMatchSnapshot();
  });
});
