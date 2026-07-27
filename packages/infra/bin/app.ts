#!/usr/bin/env node
import "source-map-support/register";
import * as cdk from "aws-cdk-lib";
import { WalkingSkeletonStack } from "../lib/walking-skeleton-stack.js";
import { FullStack } from "../lib/full-stack.js";

const app = new cdk.App();

const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION ?? "ap-northeast-2",
};

new WalkingSkeletonStack(app, "AwsDebutWalkingSkeleton", { env });

new FullStack(app, "AwsDebutFull", { env });
