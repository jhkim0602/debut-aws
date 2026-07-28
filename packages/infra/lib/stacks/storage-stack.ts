import * as cdk from "aws-cdk-lib";
import { Construct } from "constructs";
import { StorageConstruct } from "../constructs/storage-construct.js";
import { QueueConstruct } from "../constructs/queue-construct.js";
import { SchedulerConstruct } from "../constructs/scheduler-construct.js";

export interface StorageStackProps extends cdk.StackProps {
  readonly environment: string;
}

export class StorageStack extends cdk.Stack {
  public readonly storage: StorageConstruct;
  public readonly queues: QueueConstruct;
  public readonly scheduler: SchedulerConstruct;

  constructor(scope: Construct, id: string, props: StorageStackProps) {
    super(scope, id, props);

    this.storage = new StorageConstruct(this, "Storage", {
      environment: props.environment,
    });

    this.queues = new QueueConstruct(this, "Queues", {
      environment: props.environment,
    });

    this.scheduler = new SchedulerConstruct(this, "Scheduler", {
      crawlerQueue: this.queues.crawlerQueue,
      environment: props.environment,
    });
  }
}
