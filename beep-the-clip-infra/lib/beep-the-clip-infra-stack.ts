import * as path from 'path';
import * as cdk from 'aws-cdk-lib/core';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as pipes from 'aws-cdk-lib/aws-pipes';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import { Construct } from 'constructs';

export interface BeepTheClipInfraStackProps extends cdk.StackProps {
  /** Public HTTPS URL of the backend (a tunnel during local development). The Lambda calls it. */
  backendUrl: string;
  /** Shared secret sent in X-Internal-Token. Must equal INTERNAL_API_TOKEN in the backend. */
  internalToken: string;
  /** Existing bucket (not managed by this stack) holding videos/ and, from Phase 2d, transcripts/. */
  videoBucketName: string;
}

/** Wait between two GetTranscriptionJob calls. */
const POLL_INTERVAL = cdk.Duration.seconds(20);
/** 150 checks x 20 s = 50 minutes before the job is marked failed. */
const MAX_POLLS = 150;

/**
 * Phase 2d: SQS -> EventBridge Pipe -> Step Functions -> Transcribe -> Lambda -> backend.
 *
 * ParseMessage -> MarkRunning -> StartTranscription -> poll GetTranscription every 20 s
 *   -> COMPLETED: AnalyzeTranscript (finds censored words, posts them to the backend, completes the job)
 *   -> FAILED / too many polls / any error: MarkFailed
 */
export class BeepTheClipInfraStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: BeepTheClipInfraStackProps) {
    super(scope, id, props);

    // The Lambda sends the shared secret, so never allow plain HTTP.
    if (!props.backendUrl.startsWith('https://')) {
      throw new Error('backendUrl must start with https:// because the Lambda sends a secret to it.');
    }
    if (props.internalToken.length < 32) {
      throw new Error('internalToken must be at least 32 characters.');
    }
    // Same rule as Transcribe's OutputBucketName; also keeps the name safe inside the S3 URI.
    if (!/^[a-z0-9][.\-a-z0-9]{1,61}[a-z0-9]$/.test(props.videoBucketName)) {
      throw new Error('videoBucketName is not a valid S3 bucket name.');
    }

    cdk.Tags.of(this).add('project', 'beep-the-clip');

    // ---- Queues -------------------------------------------------------
    // Same names as the queues first created by hand, so the backend's
    // SQS_QUEUE_URL and IAM policy keep working. Delete the manual queues
    // before the first deploy, otherwise CloudFormation fails on the name clash.
    const dlq = new sqs.Queue(this, 'AnalysisDlq', {
      queueName: 'beep-the-clip-analysis-dlq',
      retentionPeriod: cdk.Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });

    const queue = new sqs.Queue(this, 'AnalysisQueue', {
      queueName: 'beep-the-clip-analysis',
      visibilityTimeout: cdk.Duration.seconds(60),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      // AWS suggests at least 5 receives so a throttled pipe does not push good messages to the DLQ.
      deadLetterQueue: { queue: dlq, maxReceiveCount: 5 },
    });

    new cloudwatch.Alarm(this, 'DlqNotEmptyAlarm', {
      alarmName: 'beep-the-clip-analysis-dlq-not-empty',
      alarmDescription: 'A message failed to start an analysis and landed in the dead-letter queue.',
      metric: dlq.metricApproximateNumberOfMessagesVisible({ period: cdk.Duration.minutes(1) }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    // ---- Lambda: tells the backend about job progress -----------------
    const updateJobStatus = new lambda.Function(this, 'UpdateJobStatusFn', {
      runtime: lambda.Runtime.PYTHON_3_12,
      handler: 'handler.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '..', 'lambda', 'update_job_status')),
      timeout: cdk.Duration.seconds(15),
      memorySize: 128,
      environment: {
        BACKEND_URL: props.backendUrl.replace(/\/+$/, ''),
        // Dev only: this value is visible in the CloudFormation template and the Lambda console.
        INTERNAL_API_TOKEN: props.internalToken,
      },
      logGroup: new logs.LogGroup(this, 'UpdateJobStatusLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    });

    // ---- Lambda: finds censored words and reports them -----------------
    const videoBucket = s3.Bucket.fromBucketName(this, 'VideoBucket', props.videoBucketName);

    const analyzeTranscriptFn = new lambda.Function(this, 'AnalyzeTranscriptFn', {
      runtime: lambda.Runtime.PYTHON_3_12,
      handler: 'handler.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '..', 'lambda', 'analyze_transcript')),
      // Transcripts of long videos are several MB of JSON.
      timeout: cdk.Duration.minutes(2),
      memorySize: 512,
      environment: {
        BACKEND_URL: props.backendUrl.replace(/\/+$/, ''),
        // Dev only: this value is visible in the CloudFormation template and the Lambda console.
        INTERNAL_API_TOKEN: props.internalToken,
      },
      logGroup: new logs.LogGroup(this, 'AnalyzeTranscriptLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    });
    videoBucket.grantRead(analyzeTranscriptFn, 'transcripts/*');

    // ---- State machine ------------------------------------------------
    // Retry only errors the Lambda marks as temporary.
    const retryTransient: sfn.RetryProps = {
      errors: ['TransientBackendError'],
      interval: cdk.Duration.seconds(5),
      maxAttempts: 3,
      backoffRate: 2,
    };

    const callBackend = (stateId: string, fields: Record<string, unknown>) =>
      new tasks.LambdaInvoke(this, stateId, {
        lambdaFunction: updateJobStatus,
        payload: sfn.TaskInput.fromObject({
          job_id: sfn.JsonPath.stringAt('$.message.job_id'),
          execution_arn: sfn.JsonPath.stringAt('$$.Execution.Id'),
          ...fields,
        }),
        // Keep the original input for the next state.
        resultPath: sfn.JsonPath.DISCARD,
      }).addRetry(retryTransient);

    // The pipe delivers an array of SQS records and `body` is still a JSON string.
    const parseMessage = new sfn.Pass(this, 'ParseMessage', {
      parameters: { 'message.$': 'States.StringToJson($[0].body)' },
    });

    const markRunning = callBackend('MarkRunning', { status: 'running' });

    const jobId = sfn.JsonPath.stringAt('$.message.job_id');
    const transcriptionJobName = sfn.JsonPath.format('beep-{}', jobId);
    const transcriptKey = sfn.JsonPath.format('transcripts/{}.json', jobId);

    // Transcribe reads the video and writes the transcript with the state machine role's
    // permissions (granted on the bucket below). The bucket comes from props, not the message,
    // so a message can only point at a key inside our own bucket.
    const startTranscription = new tasks.CallAwsService(this, 'StartTranscription', {
      service: 'transcribe',
      action: 'startTranscriptionJob',
      parameters: {
        // Unique per job: a second execution for the same job gets ConflictException (handled below).
        TranscriptionJobName: transcriptionJobName,
        LanguageCode: sfn.JsonPath.stringAt('$.message.language_code'),
        MediaFormat: 'mp4',
        Media: {
          MediaFileUri: sfn.JsonPath.format(
            `s3://${props.videoBucketName}/{}`,
            sfn.JsonPath.stringAt('$.message.s3_key'),
          ),
        },
        OutputBucketName: props.videoBucketName,
        OutputKey: transcriptKey,
      },
      // StartTranscriptionJob and GetTranscriptionJob have no resource type in IAM,
      // so "*" is the only option. What Transcribe can read and write is limited by the S3 grants.
      iamResources: ['*'],
      resultPath: sfn.JsonPath.DISCARD,
    });

    const startPolling = new sfn.Pass(this, 'StartPolling', {
      result: sfn.Result.fromObject({ count: 0 }),
      resultPath: '$.poll',
    });

    const waitForTranscription = new sfn.Wait(this, 'WaitForTranscription', {
      time: sfn.WaitTime.duration(POLL_INTERVAL),
    });

    const getTranscription = new tasks.CallAwsService(this, 'GetTranscription', {
      service: 'transcribe',
      action: 'getTranscriptionJob',
      parameters: { TranscriptionJobName: transcriptionJobName },
      iamResources: ['*'],
      resultPath: '$.transcription',
    });

    const countPoll = new sfn.Pass(this, 'CountPoll', {
      parameters: { count: sfn.JsonPath.mathAdd(sfn.JsonPath.numberAt('$.poll.count'), 1) },
      resultPath: '$.poll',
    });

    const transcriptionFailed = new sfn.Pass(this, 'TranscriptionFailed', {
      parameters: {
        Error: 'TranscriptionFailed',
        Cause: sfn.JsonPath.stringAt('$.transcription.TranscriptionJob.FailureReason'),
      },
      resultPath: '$.error',
    });

    const transcriptionTimedOut = new sfn.Pass(this, 'TranscriptionTimedOut', {
      parameters: {
        Error: 'TranscriptionTimedOut',
        Cause: `Transcription did not finish after ${MAX_POLLS} checks.`,
      },
      resultPath: '$.error',
    });

    const analyzeTranscript = new tasks.LambdaInvoke(this, 'AnalyzeTranscript', {
      lambdaFunction: analyzeTranscriptFn,
      payload: sfn.TaskInput.fromObject({
        job_id: jobId,
        language_code: sfn.JsonPath.stringAt('$.message.language_code'),
        censor_words: sfn.JsonPath.listAt('$.message.censor_words'),
        transcript_bucket: props.videoBucketName,
        transcript_key: transcriptKey,
        execution_arn: sfn.JsonPath.stringAt('$$.Execution.Id'),
      }),
      resultPath: sfn.JsonPath.DISCARD,
    }).addRetry(retryTransient);

    const markFailed = callBackend('MarkFailed', {
      status: 'failed',
      error_message: sfn.JsonPath.format(
        '{}: {}',
        sfn.JsonPath.stringAt('$.error.Error'),
        sfn.JsonPath.stringAt('$.error.Cause'),
      ),
    });
    markFailed.next(
      new sfn.Fail(this, 'JobFailed', { error: 'AnalysisFailed', cause: 'The analysis job failed.' }),
    );

    const catchToFailed: sfn.CatchProps = { resultPath: '$.error' };
    const retryTranscribeThrottling: sfn.RetryProps = {
      errors: ['Transcribe.LimitExceededException', 'Transcribe.InternalFailureException'],
      interval: cdk.Duration.seconds(5),
      maxAttempts: 3,
      backoffRate: 2,
    };

    markRunning.addCatch(markFailed, catchToFailed);
    startTranscription
      .addRetry(retryTranscribeThrottling)
      // The same job was started before (duplicate SQS delivery): just wait for it.
      .addCatch(startPolling, { errors: ['Transcribe.ConflictException'], resultPath: sfn.JsonPath.DISCARD })
      .addCatch(markFailed, catchToFailed);
    getTranscription.addRetry(retryTranscribeThrottling).addCatch(markFailed, catchToFailed);
    analyzeTranscript.addCatch(markFailed, catchToFailed);

    transcriptionFailed.next(markFailed);
    transcriptionTimedOut.next(markFailed);

    const jobStatus = '$.transcription.TranscriptionJob.TranscriptionJobStatus';
    const checkTranscription = new sfn.Choice(this, 'TranscriptionDone?')
      .when(sfn.Condition.stringEquals(jobStatus, 'COMPLETED'), analyzeTranscript)
      .when(sfn.Condition.stringEquals(jobStatus, 'FAILED'), transcriptionFailed)
      .otherwise(
        countPoll.next(
          new sfn.Choice(this, 'TooManyPolls?')
            .when(sfn.Condition.numberGreaterThanEquals('$.poll.count', MAX_POLLS), transcriptionTimedOut)
            .otherwise(waitForTranscription),
        ),
      );

    startPolling.next(waitForTranscription);
    waitForTranscription.next(getTranscription);
    getTranscription.next(checkTranscription);

    const stateMachine = new sfn.StateMachine(this, 'AnalysisStateMachine', {
      stateMachineName: 'beep-the-clip-analysis',
      stateMachineType: sfn.StateMachineType.STANDARD,
      definitionBody: sfn.DefinitionBody.fromChainable(
        parseMessage.next(markRunning).next(startTranscription).next(startPolling),
      ),
      // Longer than MAX_POLLS * POLL_INTERVAL, so the timeout path (which reports the failure) runs first.
      timeout: cdk.Duration.minutes(60),
      logs: {
        destination: new logs.LogGroup(this, 'StateMachineLogs', {
          retention: logs.RetentionDays.ONE_WEEK,
          removalPolicy: cdk.RemovalPolicy.DESTROY,
        }),
        level: sfn.LogLevel.ERROR,
      },
    });

    // Transcribe uses the caller's permissions: read the video (GetObject + ListBucket), write the transcript.
    videoBucket.grantRead(stateMachine, 'videos/*');
    videoBucket.grantPut(stateMachine, 'transcripts/*');

    // ---- Pipe: SQS -> state machine -----------------------------------
    const pipeRole = new iam.Role(this, 'AnalysisPipeRole', {
      assumedBy: new iam.ServicePrincipal('pipes.amazonaws.com', {
        conditions: { StringEquals: { 'aws:SourceAccount': cdk.Aws.ACCOUNT_ID } },
      }),
    });
    queue.grantConsumeMessages(pipeRole);
    stateMachine.grantStartExecution(pipeRole);

    const pipe = new pipes.CfnPipe(this, 'AnalysisPipe', {
      name: 'beep-the-clip-analysis',
      roleArn: pipeRole.roleArn,
      source: queue.queueArn,
      sourceParameters: { sqsQueueParameters: { batchSize: 1 } },
      target: stateMachine.stateMachineArn,
      // Standard workflows can only be started asynchronously.
      targetParameters: { stepFunctionStateMachineParameters: { invocationType: 'FIRE_AND_FORGET' } },
    });
    // Create the role's policy before the pipe, or the pipe is created without permissions.
    pipe.node.addDependency(pipeRole);

    new cdk.CfnOutput(this, 'QueueUrl', { value: queue.queueUrl });
    new cdk.CfnOutput(this, 'QueueArn', { value: queue.queueArn });
    new cdk.CfnOutput(this, 'StateMachineArn', { value: stateMachine.stateMachineArn });
  }
}
