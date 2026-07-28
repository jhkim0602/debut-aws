import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import { Construct } from "constructs";
import { DataConstruct } from "../constructs/data-construct.js";

export interface DataStackProps extends cdk.StackProps {
  readonly vpc: ec2.IVpc;
  readonly rdsSg: ec2.ISecurityGroup;
  readonly redisSg: ec2.ISecurityGroup;
  readonly environment: string;
}

export class DataStack extends cdk.Stack {
  public readonly data: DataConstruct;

  constructor(scope: Construct, id: string, props: DataStackProps) {
    super(scope, id, props);

    this.data = new DataConstruct(this, "Data", {
      vpc: props.vpc,
      rdsSg: props.rdsSg,
      redisSg: props.redisSg,
      environment: props.environment,
    });
  }
}
