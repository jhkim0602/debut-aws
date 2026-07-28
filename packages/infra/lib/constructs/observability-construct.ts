import { Construct } from "constructs";
import * as cdk from "aws-cdk-lib";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as sns from "aws-cdk-lib/aws-sns";
import * as logs from "aws-cdk-lib/aws-logs";

export interface ObservabilityConstructProps {
  readonly environment: string;
  readonly clusterName: string;
  readonly serviceNames: string[];
}

export class ObservabilityConstruct extends Construct {
  public readonly alarmTopic: sns.Topic;
  public readonly criticalTopic: sns.Topic;
  public readonly dashboard: cloudwatch.Dashboard;

  constructor(scope: Construct, id: string, props: ObservabilityConstructProps) {
    super(scope, id);

    // SNS Topics for alarms
    this.alarmTopic = new sns.Topic(this, "AlarmTopic", {
      topicName: `aws-debut-${props.environment}-alarms`,
      displayName: "AWS Debut Alarms",
    });

    this.criticalTopic = new sns.Topic(this, "CriticalTopic", {
      topicName: `aws-debut-${props.environment}-critical`,
      displayName: "AWS Debut Critical Alarms (PagerDuty)",
    });

    // Per-service error metric filters and alarms
    for (const svc of props.serviceNames) {
      const logGroupName = `/aws-debut/${props.environment}/${svc}`;

      // Error rate metric filter
      new logs.MetricFilter(this, `${this.pascalCase(svc)}ErrorFilter`, {
        logGroup: logs.LogGroup.fromLogGroupName(this, `${this.pascalCase(svc)}LogRef`, logGroupName),
        metricNamespace: "AwsDebut",
        metricName: `${svc}/ErrorCount`,
        filterPattern: logs.FilterPattern.anyTerm("ERROR", "error", "Error"),
        metricValue: "1",
        defaultValue: 0,
      });

      // High error rate alarm
      new cloudwatch.Alarm(this, `${this.pascalCase(svc)}ErrorAlarm`, {
        alarmName: `aws-debut-${props.environment}-${svc}-errors`,
        alarmDescription: `High error rate for ${svc}`,
        metric: new cloudwatch.Metric({
          namespace: "AwsDebut",
          metricName: `${svc}/ErrorCount`,
          statistic: "Sum",
          period: cdk.Duration.minutes(5),
        }),
        threshold: 10,
        evaluationPeriods: 2,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction({ bind: () => ({ alarmActionArn: this.alarmTopic.topicArn }) });
    }

    // ECS CPU alarm (cluster-wide)
    new cloudwatch.Alarm(this, "ClusterCpuAlarm", {
      alarmName: `aws-debut-${props.environment}-cluster-cpu`,
      alarmDescription: "Cluster CPU utilization high",
      metric: new cloudwatch.Metric({
        namespace: "AWS/ECS",
        metricName: "CPUUtilization",
        dimensionsMap: { ClusterName: props.clusterName },
        statistic: "Average",
        period: cdk.Duration.minutes(5),
      }),
      threshold: 80,
      evaluationPeriods: 3,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
    }).addAlarmAction({ bind: () => ({ alarmActionArn: this.criticalTopic.topicArn }) });

    // ECS Memory alarm (cluster-wide)
    new cloudwatch.Alarm(this, "ClusterMemoryAlarm", {
      alarmName: `aws-debut-${props.environment}-cluster-memory`,
      alarmDescription: "Cluster memory utilization high",
      metric: new cloudwatch.Metric({
        namespace: "AWS/ECS",
        metricName: "MemoryUtilization",
        dimensionsMap: { ClusterName: props.clusterName },
        statistic: "Average",
        period: cdk.Duration.minutes(5),
      }),
      threshold: 85,
      evaluationPeriods: 3,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
    }).addAlarmAction({ bind: () => ({ alarmActionArn: this.criticalTopic.topicArn }) });

    // Dashboard
    this.dashboard = new cloudwatch.Dashboard(this, "Dashboard", {
      dashboardName: `aws-debut-${props.environment}`,
    });

    this.dashboard.addWidgets(
      new cloudwatch.TextWidget({
        markdown: `# AWS Debut — ${props.environment}`,
        width: 24,
        height: 1,
      })
    );

    // ECS service metrics row
    this.dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: "ECS CPU Utilization",
        left: props.serviceNames.map(
          (svc) =>
            new cloudwatch.Metric({
              namespace: "AWS/ECS",
              metricName: "CPUUtilization",
              dimensionsMap: {
                ClusterName: props.clusterName,
                ServiceName: `aws-debut-${svc}`,
              },
              statistic: "Average",
              period: cdk.Duration.minutes(1),
            })
        ),
        width: 12,
      }),
      new cloudwatch.GraphWidget({
        title: "ECS Memory Utilization",
        left: props.serviceNames.map(
          (svc) =>
            new cloudwatch.Metric({
              namespace: "AWS/ECS",
              metricName: "MemoryUtilization",
              dimensionsMap: {
                ClusterName: props.clusterName,
                ServiceName: `aws-debut-${svc}`,
              },
              statistic: "Average",
              period: cdk.Duration.minutes(1),
            })
        ),
        width: 12,
      })
    );

    // ALB metrics row
    this.dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: "ALB Request Count",
        left: [
          new cloudwatch.Metric({
            namespace: "AWS/ApplicationELB",
            metricName: "RequestCount",
            statistic: "Sum",
            period: cdk.Duration.minutes(1),
          }),
        ],
        width: 8,
      }),
      new cloudwatch.GraphWidget({
        title: "ALB 5xx Errors",
        left: [
          new cloudwatch.Metric({
            namespace: "AWS/ApplicationELB",
            metricName: "HTTPCode_Target_5XX_Count",
            statistic: "Sum",
            period: cdk.Duration.minutes(1),
          }),
        ],
        width: 8,
      }),
      new cloudwatch.GraphWidget({
        title: "ALB Latency (p99)",
        left: [
          new cloudwatch.Metric({
            namespace: "AWS/ApplicationELB",
            metricName: "TargetResponseTime",
            statistic: "p99",
            period: cdk.Duration.minutes(1),
          }),
        ],
        width: 8,
      })
    );
  }

  private pascalCase(s: string): string {
    return s
      .split("-")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join("");
  }
}
