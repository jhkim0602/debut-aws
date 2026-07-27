#!/usr/bin/env node
import "source-map-support/register";
import * as cdk from "aws-cdk-lib";
import { WalkingSkeletonStack } from "../lib/walking-skeleton-stack.js";

const app = new cdk.App();

new WalkingSkeletonStack(app, "AwsDebutWalkingSkeleton", {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? "us-east-1",
  },
});
