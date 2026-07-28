import * as cdk from "aws-cdk-lib";
import { Construct } from "constructs";
import { IamConstruct } from "../constructs/iam-construct.js";
import { CognitoConstruct } from "../constructs/cognito-construct.js";

export interface SecurityStackProps extends cdk.StackProps {
  readonly environment: string;
  readonly githubOrg: string;
  readonly githubRepo: string;
  readonly callbackUrls: string[];
  readonly logoutUrls: string[];
}

export class SecurityStack extends cdk.Stack {
  public readonly iam: IamConstruct;
  public readonly cognito: CognitoConstruct;

  constructor(scope: Construct, id: string, props: SecurityStackProps) {
    super(scope, id, props);

    this.iam = new IamConstruct(this, "Iam", {
      githubOrg: props.githubOrg,
      githubRepo: props.githubRepo,
      environment: props.environment,
    });

    this.cognito = new CognitoConstruct(this, "Cognito", {
      environment: props.environment,
      callbackUrls: props.callbackUrls,
      logoutUrls: props.logoutUrls,
    });
  }
}
