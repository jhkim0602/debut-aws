import { describe, it, expect } from "vitest";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { StorageConstruct } from "../../lib/constructs/storage-construct.js";

describe("StorageConstruct", () => {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, "TestStack", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  new StorageConstruct(stack, "Storage", { environment: "test" });
  const template = Template.fromStack(stack);

  it("creates 3 S3 buckets", () => {
    template.resourceCountIs("AWS::S3::Bucket", 3);
  });

  it("all buckets block public access", () => {
    const buckets = template.findResources("AWS::S3::Bucket");
    for (const bucket of Object.values(buckets)) {
      expect((bucket as any).Properties.PublicAccessBlockConfiguration).toEqual({
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      });
    }
  });

  it("creates 5 ECR repositories", () => {
    template.resourceCountIs("AWS::ECR::Repository", 5);
  });

  it("ECR repos have image scan on push", () => {
    template.hasResourceProperties("AWS::ECR::Repository", {
      ImageScanningConfiguration: { ScanOnPush: true },
    });
  });

  it("ECR repos have lifecycle rules", () => {
    const repos = template.findResources("AWS::ECR::Repository");
    const reposWithLifecycle = Object.values(repos).filter(
      (r: any) => r.Properties?.LifecyclePolicy?.LifecyclePolicyText
    );
    expect(reposWithLifecycle.length).toBe(5);
  });

  it("snapshot matches", () => {
    expect(template.toJSON()).toMatchSnapshot();
  });
});
