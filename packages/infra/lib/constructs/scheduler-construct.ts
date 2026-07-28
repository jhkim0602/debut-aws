import { Construct } from "constructs";
import * as cdk from "aws-cdk-lib";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as sqs from "aws-cdk-lib/aws-sqs";

export interface SchedulerConstructProps {
  readonly crawlerQueue: sqs.IQueue;
  readonly environment: string;
}

export class SchedulerConstruct extends Construct {
  public readonly crawlerScheduleRule: events.Rule;

  constructor(scope: Construct, id: string, props: SchedulerConstructProps) {
    super(scope, id);

    // EventBridge — daily crawler schedule (6-hour intervals)
    this.crawlerScheduleRule = new events.Rule(this, "CrawlerSchedule", {
      ruleName: `aws-debut-${props.environment}-crawler-schedule`,
      description: "Triggers crawler task queue every 6 hours",
      schedule: events.Schedule.rate(cdk.Duration.hours(6)),
      enabled: true,
    });

    this.crawlerScheduleRule.addTarget(
      new targets.SqsQueue(props.crawlerQueue, {
        message: events.RuleTargetInput.fromObject({
          source: "scheduled",
          timestamp: events.EventField.time,
        }),
      })
    );
  }
}
