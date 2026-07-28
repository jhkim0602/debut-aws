import { Construct } from "constructs";
import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as logs from "aws-cdk-lib/aws-logs";

export interface NetworkConstructProps {
  readonly environment: string;
}

export class NetworkConstruct extends Construct {
  public readonly vpc: ec2.Vpc;

  constructor(scope: Construct, id: string, props: NetworkConstructProps) {
    super(scope, id);

    // VPC: 10.0.0.0/16, 2 AZs, public/private/isolated subnets
    this.vpc = new ec2.Vpc(this, "Vpc", {
      vpcName: `aws-debut-${props.environment}`,
      ipAddresses: ec2.IpAddresses.cidr("10.0.0.0/16"),
      maxAzs: 2,
      natGateways: 1,
      subnetConfiguration: [
        {
          name: "Public",
          subnetType: ec2.SubnetType.PUBLIC,
          cidrMask: 24,
        },
        {
          name: "Private",
          subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
          cidrMask: 24,
        },
        {
          name: "Isolated",
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
          cidrMask: 24,
        },
      ],
    });

    // VPC Flow Logs
    const flowLogGroup = new logs.LogGroup(this, "FlowLogGroup", {
      logGroupName: `/aws-debut/${props.environment}/vpc-flow-logs`,
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    this.vpc.addFlowLog("FlowLog", {
      destination: ec2.FlowLogDestination.toCloudWatchLogs(flowLogGroup),
      trafficType: ec2.FlowLogTrafficType.ALL,
    });

    // VPC Endpoints - S3 Gateway
    this.vpc.addGatewayEndpoint("S3Endpoint", {
      service: ec2.GatewayVpcEndpointAwsService.S3,
    });

    // VPC Interface Endpoints
    const interfaceEndpoints: Array<{ id: string; service: ec2.InterfaceVpcEndpointAwsService }> = [
      { id: "EcrApi", service: ec2.InterfaceVpcEndpointAwsService.ECR },
      { id: "EcrDkr", service: ec2.InterfaceVpcEndpointAwsService.ECR_DOCKER },
      { id: "CloudWatchLogs", service: ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS },
      { id: "SecretsManager", service: ec2.InterfaceVpcEndpointAwsService.SECRETS_MANAGER },
      { id: "Sqs", service: ec2.InterfaceVpcEndpointAwsService.SQS },
      { id: "Ssm", service: ec2.InterfaceVpcEndpointAwsService.SSM },
      { id: "Xray", service: ec2.InterfaceVpcEndpointAwsService.XRAY },
      { id: "Bedrock", service: ec2.InterfaceVpcEndpointAwsService.BEDROCK_RUNTIME },
    ];

    for (const ep of interfaceEndpoints) {
      this.vpc.addInterfaceEndpoint(ep.id, {
        service: ep.service,
        subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      });
    }
  }
}
