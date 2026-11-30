import * as cdk from 'aws-cdk-lib/core';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { BeepTheClipInfraStack } from '../lib/beep-the-clip-infra-stack';

const TOKEN = 'a'.repeat(64);

function buildStack(overrides: { backendUrl?: string; internalToken?: string } = {}) {
  const app = new cdk.App();
  return new BeepTheClipInfraStack(app, 'TestStack', {
    backendUrl: overrides.backendUrl ?? 'https://example.trycloudflare.com/',
    internalToken: overrides.internalToken ?? TOKEN,
  });
}

describe('analysis pipeline', () => {
  const template = Template.fromStack(buildStack());

  test('main queue redrives to the DLQ after 5 receives', () => {
    template.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'beep-the-clip-analysis',
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 5 }),
    });
  });

  test('DLQ keeps messages for 14 days', () => {
    template.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'beep-the-clip-analysis-dlq',
      MessageRetentionPeriod: 14 * 24 * 60 * 60,
    });
  });

  test('alarm fires when the DLQ has a message', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'ApproximateNumberOfMessagesVisible',
      Threshold: 1,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
    });
  });

  test('pipe reads one message at a time and starts the workflow asynchronously', () => {
    template.hasResourceProperties('AWS::Pipes::Pipe', {
      SourceParameters: { SqsQueueParameters: { BatchSize: 1 } },
      TargetParameters: { StepFunctionStateMachineParameters: { InvocationType: 'FIRE_AND_FORGET' } },
    });
  });

  test('state machine is a Standard workflow', () => {
    template.hasResourceProperties('AWS::StepFunctions::StateMachine', {
      StateMachineType: 'STANDARD',
    });
  });

  test('lambda gets the backend URL without a trailing slash', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({ BACKEND_URL: 'https://example.trycloudflare.com' }),
      },
    });
  });

  test('pipe role can only be assumed by Pipes from this account', () => {
    template.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: Match.objectLike({
        Statement: [
          Match.objectLike({
            Principal: { Service: 'pipes.amazonaws.com' },
            Condition: { StringEquals: { 'aws:SourceAccount': Match.anyValue() } },
          }),
        ],
      }),
    });
  });
});

describe('input checks', () => {
  test('rejects a plain HTTP backend URL', () => {
    expect(() => buildStack({ backendUrl: 'http://example.com' })).toThrow(/https/);
  });

  test('rejects a short token', () => {
    expect(() => buildStack({ internalToken: 'short' })).toThrow(/32/);
  });
});
