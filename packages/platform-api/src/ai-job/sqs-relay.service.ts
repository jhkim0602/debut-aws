import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  SQSClient,
  SendMessageCommand,
  SendMessageBatchCommand,
  type SendMessageBatchRequestEntry,
} from '@aws-sdk/client-sqs';
import { randomUUID } from 'crypto';

export interface SqsJobMessage {
  jobId: string;
  eventType: string;
  payload: Record<string, unknown>;
  deduplicationId?: string;
}

@Injectable()
export class SqsRelayService {
  private readonly logger = new Logger(SqsRelayService.name);
  private readonly sqsClient: SQSClient;
  private readonly queueUrl: string;

  constructor(private readonly config: ConfigService) {
    this.queueUrl = this.config.get<string>('SQS_AI_JOB_QUEUE_URL', '');
    this.sqsClient = new SQSClient({
      region: this.config.get<string>('AWS_REGION', 'us-east-1'),
    });
  }

  async publish(message: SqsJobMessage): Promise<string | undefined> {
    if (!this.queueUrl) {
      this.logger.warn('SQS_AI_JOB_QUEUE_URL not configured, skipping publish');
      return undefined;
    }

    const messageId = randomUUID();
    const command = new SendMessageCommand({
      QueueUrl: this.queueUrl,
      MessageBody: JSON.stringify({
        jobId: message.jobId,
        eventType: message.eventType,
        payload: message.payload,
        timestamp: new Date().toISOString(),
      }),
      MessageGroupId: message.jobId,
      MessageDeduplicationId: message.deduplicationId ?? messageId,
    });

    try {
      const result = await this.sqsClient.send(command);
      this.logger.log(`Published message for job ${message.jobId}: ${result.MessageId}`);
      return result.MessageId;
    } catch (error) {
      this.logger.error(
        `Failed to publish message for job ${message.jobId}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw error;
    }
  }

  async publishBatch(messages: SqsJobMessage[]): Promise<{ successful: string[]; failed: string[] }> {
    if (!this.queueUrl) {
      this.logger.warn('SQS_AI_JOB_QUEUE_URL not configured, skipping batch publish');
      return { successful: [], failed: messages.map(m => m.jobId) };
    }

    const entries: SendMessageBatchRequestEntry[] = messages.map((msg) => ({
      Id: msg.jobId,
      MessageBody: JSON.stringify({
        jobId: msg.jobId,
        eventType: msg.eventType,
        payload: msg.payload,
        timestamp: new Date().toISOString(),
      }),
      MessageGroupId: msg.jobId,
      MessageDeduplicationId: msg.deduplicationId ?? randomUUID(),
    }));

    const command = new SendMessageBatchCommand({
      QueueUrl: this.queueUrl,
      Entries: entries,
    });

    try {
      const result = await this.sqsClient.send(command);
      const successful = (result.Successful ?? []).map(s => s.Id!);
      const failed = (result.Failed ?? []).map(f => f.Id!);

      if (failed.length > 0) {
        this.logger.warn(`Batch publish: ${failed.length} messages failed`);
      }

      return { successful, failed };
    } catch (error) {
      this.logger.error('Batch publish failed entirely', error instanceof Error ? error.stack : String(error));
      throw error;
    }
  }
}
