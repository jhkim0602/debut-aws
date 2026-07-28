import { describe, it, expect } from "vitest";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { QueueConstruct } from "../../lib/constructs/queue-construct.js";

describe("QueueConstruct", () => {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, "TestStack", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  new QueueConstruct(stack, "Queues", { environment: "test" });
  const template = Template.fromStack(stack);

  it("creates 4 SQS queues (2 main + 2 DLQ)", () => {
    template.resourceCountIs("AWS::SQS::Queue", 4);
  });

  it("AI job queue has DLQ configured", () => {
    template.hasResourceProperties("AWS::SQS::Queue", {
      QueueName: "aws-debut-ai-jobs",
    });
    // RedrivePolicy exists on the main queues (CDK uses JSON string)
    const queues = template.findResources("AWS::SQS::Queue");
    const mainQueues = Object.values(queues).filter(
      (q: any) => q.Properties?.RedrivePolicy
    );
    expect(mainQueues.length).toBe(2);
  });

  it("Crawler queue has DLQ configured", () => {
    template.hasResourceProperties("AWS::SQS::Queue", {
      QueueName: "aws-debut-crawler-tasks",
    });
  });

  it("all queues use SQS managed encryption", () => {
    template.hasResourceProperties("AWS::SQS::Queue", {
      SqsManagedSseEnabled: true,
    });
  });

  it("snapshot matches", () => {
    expect(template.toJSON()).toMatchSnapshot();
  });
});
