import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import { Construct } from "constructs";
import { NetworkConstruct } from "../constructs/network-construct.js";
import { SecurityConstruct } from "../constructs/security-construct.js";

export interface NetworkStackProps extends cdk.StackProps {
  readonly environment: string;
}

export class NetworkStack extends cdk.Stack {
  public readonly vpc: ec2.Vpc;
  public readonly security: SecurityConstruct;

  constructor(scope: Construct, id: string, props: NetworkStackProps) {
    super(scope, id, props);

    const network = new NetworkConstruct(this, "Network", {
      environment: props.environment,
    });

    this.vpc = network.vpc;

    this.security = new SecurityConstruct(this, "Security", {
      vpc: this.vpc,
    });
  }
}
