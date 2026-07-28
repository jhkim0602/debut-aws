import { Construct } from "constructs";
import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as elbv2 from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as wafv2 from "aws-cdk-lib/aws-wafv2";

export interface AlbTargetConfig {
  readonly service: ecs.FargateService;
  readonly containerPort: number;
  readonly pathPatterns: string[];
  readonly priority: number;
  readonly healthCheckPath?: string;
}

export interface EdgeConstructProps {
  readonly vpc: ec2.IVpc;
  readonly albSg: ec2.ISecurityGroup;
  readonly assetsBucket: s3.IBucket;
  readonly albLogsBucket: s3.IBucket;
  readonly targets: AlbTargetConfig[];
  readonly environment: string;
  /** ACM certificate ARN for HTTPS. If not provided, routing uses HTTP listener. */
  readonly certificateArn?: string;
}

export class EdgeConstruct extends Construct {
  public readonly alb: elbv2.ApplicationLoadBalancer;
  public readonly httpsListener: elbv2.ApplicationListener | undefined;
  public readonly httpListener: elbv2.ApplicationListener;
  public readonly routingListener: elbv2.ApplicationListener;
  public readonly cdn: cloudfront.Distribution;
  public readonly waf: wafv2.CfnWebACL;

  constructor(scope: Construct, id: string, props: EdgeConstructProps) {
    super(scope, id);

    // ALB — internet-facing, public subnets
    this.alb = new elbv2.ApplicationLoadBalancer(this, "Alb", {
      vpc: props.vpc,
      internetFacing: true,
      securityGroup: props.albSg,
      loadBalancerName: `aws-debut-${props.environment}`,
    });

    this.alb.logAccessLogs(props.albLogsBucket, "alb-logs");

    if (props.certificateArn) {
      // When cert is available: HTTP redirects to HTTPS, HTTPS handles routing
      this.httpListener = this.alb.addListener("HttpListener", {
        port: 80,
        defaultAction: elbv2.ListenerAction.redirect({
          protocol: "HTTPS",
          port: "443",
          permanent: true,
        }),
      });

      this.httpsListener = this.alb.addListener("HttpsListener", {
        port: 443,
        protocol: elbv2.ApplicationProtocol.HTTPS,
        certificates: [
          elbv2.ListenerCertificate.fromArn(props.certificateArn),
        ],
        defaultAction: elbv2.ListenerAction.fixedResponse(404, {
          messageBody: "Not Found",
        }),
        open: false,
      });

      this.routingListener = this.httpsListener;
    } else {
      // No cert yet: HTTP listener handles routing directly
      this.httpListener = this.alb.addListener("HttpListener", {
        port: 80,
        defaultAction: elbv2.ListenerAction.fixedResponse(404, {
          messageBody: "Not Found",
        }),
      });

      this.routingListener = this.httpListener;
    }

    // Path-based routing targets
    for (const target of props.targets) {
      const tgId = `Tg${target.priority}`;
      const targetGroup = new elbv2.ApplicationTargetGroup(this, tgId, {
        vpc: props.vpc,
        port: target.containerPort,
        protocol: elbv2.ApplicationProtocol.HTTP,
        targetType: elbv2.TargetType.IP,
        healthCheck: {
          path: target.healthCheckPath ?? "/",
          healthyThresholdCount: 2,
          unhealthyThresholdCount: 3,
          interval: cdk.Duration.seconds(30),
          timeout: cdk.Duration.seconds(5),
        },
        deregistrationDelay: cdk.Duration.seconds(30),
      });

      target.service.attachToApplicationTargetGroup(targetGroup);

      new elbv2.ApplicationListenerRule(this, `Rule${target.priority}`, {
        listener: this.routingListener,
        priority: target.priority,
        conditions: [elbv2.ListenerCondition.pathPatterns(target.pathPatterns)],
        targetGroups: [targetGroup],
      });
    }

    // CloudFront distribution — OAC to S3 assets
    this.cdn = new cloudfront.Distribution(this, "CDN", {
      comment: `aws-debut ${props.environment} CDN`,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(props.assetsBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
      },
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
    });

    // WAFv2 WebACL for ALB
    this.waf = new wafv2.CfnWebACL(this, "WebAcl", {
      name: `aws-debut-${props.environment}-waf`,
      scope: "REGIONAL",
      defaultAction: { allow: {} },
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: `aws-debut-${props.environment}-waf`,
        sampledRequestsEnabled: true,
      },
      rules: [
        {
          name: "AWSManagedRulesCommonRuleSet",
          priority: 1,
          overrideAction: { none: {} },
          statement: {
            managedRuleGroupStatement: {
              vendorName: "AWS",
              name: "AWSManagedRulesCommonRuleSet",
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: "CommonRuleSet",
            sampledRequestsEnabled: true,
          },
        },
        {
          name: "AWSManagedRulesKnownBadInputs",
          priority: 2,
          overrideAction: { none: {} },
          statement: {
            managedRuleGroupStatement: {
              vendorName: "AWS",
              name: "AWSManagedRulesKnownBadInputsRuleSet",
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: "KnownBadInputs",
            sampledRequestsEnabled: true,
          },
        },
        {
          name: "RateLimit",
          priority: 3,
          action: { block: {} },
          statement: {
            rateBasedStatement: {
              limit: 2000,
              aggregateKeyType: "IP",
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: "RateLimit",
            sampledRequestsEnabled: true,
          },
        },
      ],
    });

    // Associate WAF with ALB
    new wafv2.CfnWebACLAssociation(this, "WafAlbAssoc", {
      resourceArn: this.alb.loadBalancerArn,
      webAclArn: this.waf.attrArn,
    });
  }
}
