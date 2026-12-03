import * as cdk from 'aws-cdk-lib/core';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { BeepTheClipInfraStack } from '../lib/beep-the-clip-infra-stack';

const TOKEN = 'a'.repeat(64);

const BUCKET = 'beep-the-clip-videos';

function buildStack(
  overrides: { backendUrl?: string; internalToken?: string; videoBucketName?: string } = {},
) {
  const app = new cdk.App();
  return new BeepTheClipInfraStack(app, 'TestStack', {
    backendUrl: overrides.backendUrl ?? 'https://example.trycloudflare.com/',
    internalToken: overrides.internalToken ?? TOKEN,
    videoBucketName: overrides.videoBucketName ?? BUCKET,
  });
}

/** The state machine definition as one string (CloudFormation splits it with Fn::Join). */
function definitionOf(template: Template): string {
  const machines = template.findResources('AWS::StepFunctions::StateMachine');
  const definition = Object.values(machines)[0].Properties.DefinitionString;
  return JSON.stringify(definition);
}

/** All IAM policy statements in the template, as one string. */
function policiesOf(template: Template): string {
  return JSON.stringify(template.findResources('AWS::IAM::Policy'));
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

describe('transcription and analysis (Phase 2d)', () => {
  const template = Template.fromStack(buildStack());
  const definition = definitionOf(template);
  const policies = policiesOf(template);

  test('state machine starts and polls a Transcribe job, then runs the analysis Lambda', () => {
    expect(definition).toContain('aws-sdk:transcribe:startTranscriptionJob');
    expect(definition).toContain('aws-sdk:transcribe:getTranscriptionJob');
    expect(definition).toContain('AnalyzeTranscript');
    // Phase 2c placeholder states are gone.
    expect(definition).not.toContain('AnalysisPlaceholder');
    expect(definition).not.toContain('MarkCompleted');
  });

  test('transcript goes to our bucket under transcripts/', () => {
    expect(definition).toContain(`\\"OutputBucketName\\":\\"${BUCKET}\\"`);
    expect(definition).toContain('transcripts/{}.json');
    expect(definition).toContain(`s3://${BUCKET}/{}`);
  });

  test('a duplicate start is treated as already running, and throttling is retried', () => {
    expect(definition).toContain('Transcribe.ConflictException');
    expect(definition).toContain('Transcribe.LimitExceededException');
  });

  test('polling is bounded', () => {
    expect(definition).toContain('States.MathAdd');
    expect(definition).toContain('TranscriptionTimedOut');
    template.hasResourceProperties('AWS::StepFunctions::StateMachine', {
      DefinitionString: Match.anyValue(),
    });
    const machine = Object.values(template.findResources('AWS::StepFunctions::StateMachine'))[0];
    expect(JSON.stringify(machine.Properties.DefinitionString)).toContain('\\"TimeoutSeconds\\":3600');
  });

  test('state machine may call Transcribe and use only its two S3 prefixes', () => {
    expect(policies).toContain('transcribe:startTranscriptionJob');
    expect(policies).toContain('transcribe:getTranscriptionJob');
    expect(policies).toContain(`arn:`);
    expect(policies).toContain(`${BUCKET}/videos/*`);
    expect(policies).toContain(`${BUCKET}/transcripts/*`);
    expect(policies).toContain('s3:PutObject');
  });

  test('two Lambdas: status updates and transcript analysis', () => {
    template.resourceCountIs('AWS::Lambda::Function', 2);
    template.hasResourceProperties('AWS::Lambda::Function', {
      Handler: 'handler.handler',
      Timeout: 120,
      MemorySize: 512,
      Environment: {
        Variables: Match.objectLike({ BACKEND_URL: 'https://example.trycloudflare.com' }),
      },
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

  test('rejects an invalid bucket name', () => {
    expect(() => buildStack({ videoBucketName: 'Bad_Bucket' })).toThrow(/bucket/);
  });
});
