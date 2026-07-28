import * as cdk from "aws-cdk-lib";
import { Construct } from "constructs";
import { ObservabilityConstruct } from "../constructs/observability-construct.js";

export interface ObservabilityStackProps extends cdk.StackProps {
  readonly environment: string;
  readonly clusterName: string;
  readonly serviceNames: string[];
}

export class ObservabilityStack extends cdk.Stack {
  public readonly observability: ObservabilityConstruct;

  constructor(scope: Construct, id: string, props: ObservabilityStackProps) {
    super(scope, id, props);

    this.observability = new ObservabilityConstruct(this, "Observability", {
      environment: props.environment,
      clusterName: props.clusterName,
      serviceNames: props.serviceNames,
    });
  }
}
