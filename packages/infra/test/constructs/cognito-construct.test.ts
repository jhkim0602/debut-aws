import { describe, it, expect } from "vitest";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { CognitoConstruct } from "../../lib/constructs/cognito-construct.js";

describe("CognitoConstruct", () => {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, "TestStack", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  new CognitoConstruct(stack, "Cognito", {
    environment: "test",
    callbackUrls: ["http://localhost:3000/auth/callback"],
    logoutUrls: ["http://localhost:3000/"],
  });
  const template = Template.fromStack(stack);

  it("creates a user pool with email sign-in", () => {
    template.hasResourceProperties("AWS::Cognito::UserPool", {
      UsernameAttributes: ["email"],
      AutoVerifiedAttributes: ["email"],
    });
  });

  it("user pool has password policy", () => {
    template.hasResourceProperties("AWS::Cognito::UserPool", {
      Policies: {
        PasswordPolicy: {
          MinimumLength: 8,
          RequireLowercase: true,
          RequireUppercase: true,
          RequireNumbers: true,
          RequireSymbols: false,
        },
      },
    });
  });

  it("user pool has advanced security mode enforced", () => {
    template.hasResourceProperties("AWS::Cognito::UserPool", {
      UserPoolAddOns: { AdvancedSecurityMode: "ENFORCED" },
    });
  });

  it("creates user pool client with auth code grant", () => {
    template.hasResourceProperties("AWS::Cognito::UserPoolClient", {
      AllowedOAuthFlows: ["code"],
      AllowedOAuthScopes: ["openid", "email", "profile"],
      GenerateSecret: true,
    });
  });

  it("creates user pool domain", () => {
    template.resourceCountIs("AWS::Cognito::UserPoolDomain", 1);
  });

  it("snapshot matches", () => {
    expect(template.toJSON()).toMatchSnapshot();
  });
});
