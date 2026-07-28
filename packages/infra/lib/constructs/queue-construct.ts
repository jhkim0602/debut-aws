import { Construct } from "constructs";
import * as cdk from "aws-cdk-lib";
import * as sqs from "aws-cdk-lib/aws-sqs";

export interface QueueConstructProps {
  readonly environment: string;
}

export class QueueConstruct extends Construct {
  public readonly aiJobQueue: sqs.Queue;
  public readonly aiJobDlq: sqs.Queue;
  public readonly crawlerQueue: sqs.Queue;
  public readonly crawlerDlq: sqs.Queue;

  constructor(scope: Construct, id: string, _props: QueueConstructProps) {
    super(scope, id);

    // AI Job DLQ
    this.aiJobDlq = new sqs.Queue(this, "AiJobDlq", {
      queueName: `aws-debut-ai-jobs-dlq`,
      retentionPeriod: cdk.Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
    });

    // AI Job Queue
    this.aiJobQueue = new sqs.Queue(this, "AiJobQueue", {
      queueName: `aws-debut-ai-jobs`,
      visibilityTimeout: cdk.Duration.minutes(5),
      retentionPeriod: cdk.Duration.days(7),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      deadLetterQueue: {
        queue: this.aiJobDlq,
        maxReceiveCount: 3,
      },
    });

    // Crawler DLQ
    this.crawlerDlq = new sqs.Queue(this, "CrawlerDlq", {
      queueName: `aws-debut-crawler-tasks-dlq`,
      retentionPeriod: cdk.Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
    });

    // Crawler Queue
    this.crawlerQueue = new sqs.Queue(this, "CrawlerQueue", {
      queueName: `aws-debut-crawler-tasks`,
      visibilityTimeout: cdk.Duration.minutes(10),
      retentionPeriod: cdk.Duration.days(7),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      deadLetterQueue: {
        queue: this.crawlerDlq,
        maxReceiveCount: 3,
      },
    });
  }
}
