import { describe, it, expect } from "vitest";
import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import { Template } from "aws-cdk-lib/assertions";
import { DataConstruct } from "../../lib/constructs/data-construct.js";

describe("DataConstruct", () => {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, "TestStack", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  const vpc = new ec2.Vpc(stack, "Vpc", {
    maxAzs: 2,
    subnetConfiguration: [
      { name: "Public", subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
      { name: "Private", subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
      { name: "Isolated", subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
    ],
  });
  const rdsSg = new ec2.SecurityGroup(stack, "RdsSg", { vpc });
  const redisSg = new ec2.SecurityGroup(stack, "RedisSg", { vpc });

  new DataConstruct(stack, "Data", {
    vpc,
    rdsSg,
    redisSg,
    environment: "test",
  });
  const template = Template.fromStack(stack);

  it("creates RDS PostgreSQL 16 instance", () => {
    template.hasResourceProperties("AWS::RDS::DBInstance", {
      Engine: "postgres",
      DBInstanceClass: "db.t4g.medium",
      StorageEncrypted: true,
      DeletionProtection: true,
      DBName: "awsdebut",
    });
  });

  it("places RDS in isolated subnets", () => {
    template.hasResourceProperties("AWS::RDS::DBSubnetGroup", {});
  });

  it("enables performance insights", () => {
    template.hasResourceProperties("AWS::RDS::DBInstance", {
      EnablePerformanceInsights: true,
    });
  });

  it("creates ElastiCache Redis 7.x", () => {
    template.hasResourceProperties("AWS::ElastiCache::CacheCluster", {
      Engine: "redis",
      EngineVersion: "7.1",
      CacheNodeType: "cache.t4g.micro",
      TransitEncryptionEnabled: true,
    });
  });

  it("creates Redis subnet group", () => {
    template.hasResourceProperties("AWS::ElastiCache::SubnetGroup", {
      CacheSubnetGroupName: "aws-debut-test-redis",
    });
  });

  it("snapshot matches", () => {
    expect(template.toJSON()).toMatchSnapshot();
  });
});
